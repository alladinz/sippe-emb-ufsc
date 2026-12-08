export interface ChefOverviewQueryParams {
  course?: string | null;
  status?: string | null;
  semester?: string | null;
  search?: string | null;
  limit?: string | null;
}

export function collectAvailableSemesterNames(
  planRows: { semestreId: string | null; semester: string | null }[],
  knownSemesters: { id: string; name: string }[]
): string[] {
  const nameById = new Map(knownSemesters.map((s) => [s.id, s.name]));
  const distinct = new Set<string>();

  for (const row of planRows) {
    const resolved =
      (row.semestreId ? nameById.get(row.semestreId) : undefined) ||
      row.semester?.trim() ||
      '';
    if (resolved) {
      distinct.add(resolved);
    }
  }

  return Array.from(distinct).sort((a, b) =>
    b.localeCompare(a, 'pt-BR', { numeric: true })
  );
}

export function buildChefOverviewHref(params: ChefOverviewQueryParams): string {
  const qs = new URLSearchParams();
  qs.set('tab', 'overview');

  if (params.course) qs.set('course', params.course);
  if (params.status) qs.set('status', params.status);
  if (params.semester) qs.set('semester', params.semester);
  if (params.search) qs.set('search', params.search);
  if (params.limit) qs.set('limit', params.limit);

  return `/dashboard/chef?${qs.toString()}`;
}
