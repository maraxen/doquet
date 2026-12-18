/** One tab of the feed layout. `count` is optional: a page that does not show counts leaves it out. */
export interface FeedTab {
  key: string;
  label: string;
  count?: number | null;
}
