/** Details about the reader that a campaign can use, as the compiler knows them. The words after the bar stand in when a detail is missing. */
export const MERGE_TAGS = [
  { label: 'First name', tag: '{{first_name|there}}' },
  { label: 'Last name', tag: '{{last_name}}' },
  { label: 'Advisor', tag: '{{advisor_name|your advisor}}' },
  { label: 'City', tag: '{{city|your area}}' },
];
/** Addresses the email platform fills in when it sends. They are links, so they go in with words to click. */
export const EMAIL_LINKS = [
  { label: 'Unsubscribe', tag: '{{system.unsubscribe}}' },
  { label: 'View in browser', tag: '{{system.view_in_browser}}' },
];
