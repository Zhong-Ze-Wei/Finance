/** Applies only the newest request. Invalidation also ignores work after unmount. */
export class LatestRequest {
  private version = 0;
  begin() { return ++this.version; }
  isCurrent(ticket: number) { return ticket === this.version; }
  invalidate() { this.version++; }
}
