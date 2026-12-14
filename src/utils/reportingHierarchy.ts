type Node = { id: string; parent_id: string | null; manager_id: string | null };

// Start only at the employee's own assignment. Deputy appointments do not move them.
export function reportingDepartment<T extends Node>(nodes: ReadonlyMap<string, T>, home: string, employee: string): T | undefined {
  let current = nodes.get(home);
  const seen = new Set<string>();
  while (current && current.manager_id === employee) {
    if (!current.parent_id || seen.has(current.id)) return undefined;
    seen.add(current.id);
    current = nodes.get(current.parent_id);
  }
  return current;
}
