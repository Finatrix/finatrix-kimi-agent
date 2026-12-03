/** "1 tool" / "2 tools". Pass `many` for irregular plurals ("1 category" / "2 categories"). */
export function countOf(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}
