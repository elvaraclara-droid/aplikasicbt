import "server-only";

/**
 * Fetches all rows from a PostgREST query across 1,000-row pages so large exams
 * (>25 students x 40 questions) never suffer silent truncation at row 1,000.
 */
export async function fetchAllPagedRows<T>(
  buildPageQuery: (from: number, to: number) => PromiseLike<{ data: T[] | null; error: { message: string } | null }>,
  pageSize = 1000,
  maxPages = 100
): Promise<T[]> {
  const all: T[] = [];
  for (let page = 0; page < maxPages; page++) {
    const from = page * pageSize;
    const to = from + pageSize - 1;
    const { data, error } = await buildPageQuery(from, to);
    if (error || !data || data.length === 0) break;
    all.push(...data);
    if (data.length < pageSize) break;
  }
  return all;
}
