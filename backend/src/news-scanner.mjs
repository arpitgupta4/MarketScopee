const maxKeysPerRequest = 30;
const requestSpacingMs = Math.ceil(60_000 / Math.min(Math.max(Number(process.env.NEWS_REQUESTS_PER_MINUTE ?? 45), 1), 45));
const sevenDaysMs = 7 * 24 * 60 * 60_000;

function batches(items, size) {
  return Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));
}

function asArticles(data) {
  return Object.entries(data ?? {}).flatMap(([instrumentKey, articles]) => (articles ?? []).map((article) => ({
    instrumentKey,
    articleLink: article.article_link || `${instrumentKey}:${article.published_time}:${article.heading}`,
    heading: String(article.heading ?? 'Untitled market update'),
    summary: String(article.summary ?? ''),
    thumbnail: article.thumbnail ?? null,
    publishedAt: Number(article.published_time) || Date.now()
  })));
}

export function createNewsScanner({ store, upstox }) {
  let state = { status: 'idle', totalInstruments: 0, completedInstruments: 0, totalRequests: 0, completedRequests: 0, articles: 0, currentBatch: null, startedAt: null, completedAt: null, lastError: null };
  let running = null;

  async function run() {
    const keys = store.newsInstruments();
    const groups = batches(keys, maxKeysPerRequest);
    const startedAt = Date.now();
    state = { status: 'running', totalInstruments: keys.length, completedInstruments: 0, totalRequests: groups.length, completedRequests: 0, articles: 0, currentBatch: null, startedAt, completedAt: null, lastError: null };
    store.pruneNews(startedAt - sevenDaysMs);
    for (let batchIndex = 0; batchIndex < groups.length; batchIndex += 1) {
      const instrumentKeys = groups[batchIndex];
      state.currentBatch = batchIndex + 1;
      let pageNumber = 1; let totalPages = 1;
      while (pageNumber <= totalPages) {
        const response = await upstox.getNews(instrumentKeys, { pageNumber, pageSize: 100 });
        const articles = asArticles(response.data);
        store.saveNewsArticles(articles);
        state.articles += articles.length;
        state.completedRequests += 1;
        totalPages = Math.min(Math.max(Number(response.metadata?.page?.total_pages) || 1, 1), 100);
        if (pageNumber === 1) state.totalRequests += totalPages - 1;
        pageNumber += 1;
        if (pageNumber <= totalPages) await new Promise((resolve) => setTimeout(resolve, requestSpacingMs));
      }
      state.completedInstruments += instrumentKeys.length;
      if (batchIndex < groups.length - 1) await new Promise((resolve) => setTimeout(resolve, requestSpacingMs));
    }
    state = { ...state, status: 'complete', currentBatch: null, completedAt: Date.now() };
  }

  function start() {
    if (running) return state;
    running = run().catch((error) => { state = { ...state, status: 'failed', lastError: error.message, completedAt: Date.now() }; }).finally(() => { running = null; });
    return state;
  }

  return { start, status: () => state };
}
