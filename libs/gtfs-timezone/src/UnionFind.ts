/** Sets of numbers, joined a pair at a time. */
export class UnionFind {

  private readonly parents: Int32Array;

  constructor(size: number) {
    this.parents = Int32Array.from({length: size}, (_, i) => i);
  }

  public find(i: number): number {
    while (this.parents[i] !== i) {
      i = this.parents[i] = this.parents[this.parents[i]];
    }

    return i;
  }

  public join(a: number, b: number): void {
    this.parents[this.find(a)] = this.find(b);
  }

}
