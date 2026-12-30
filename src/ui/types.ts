/**
 * One tab of the card layout. `count` is optional: a page that does not show counts leaves it out.
 * With `href` the tab is a link to that address (the current one is marked with aria-current)
 * instead of a button. `dot` shows a small mark with no number, and `dotLabel` is what a screen
 * reader hears for it, so set it whenever `dot` is set. `href` is used as given: the app must not pass
 * an address it has not checked.
 */
export interface FeedTab {
  key: string;
  label: string;
  count?: number | null;
  href?: string;
  dot?: boolean;
  dotLabel?: string;
}
