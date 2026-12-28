export interface KnownServer { id: string; label: string; url: string; /** The company must register Galley by hand and paste the client ID it is given. */ needsClient?: boolean }
/**
 * Public addresses, for the picker. Most answered an unsigned request on 2026-12-28 by asking for sign-in, which is all that was tried.
 * docs/CONNECTIONS.md says which ones, and that no real sign-in has been tested.
 */
export const KNOWN_MCP: KnownServer[] = [
  { id: 'ajo', label: 'Adobe Journey Optimizer', url: 'https://ajo-mcp.adobe.io/mcp' },
  { id: 'aem', label: 'Adobe Experience Manager', url: 'https://mcp.adobeaemcloud.com/adobe/mcp/content' },
  { id: 'marketo', label: 'Adobe Marketo Engage', url: 'https://marketo-mcp.adobe.io/mcp' },
  { id: 'workfront', label: 'Adobe Workfront', url: 'https://mcp.workfront.adobe.com/mcp/v1/workfront' },
  { id: 'asana', label: 'Asana', url: 'https://mcp.asana.com/v2/mcp', needsClient: true },
  { id: 'atlassian', label: 'Atlassian (Jira and Confluence)', url: 'https://mcp.atlassian.com/v1/mcp' },
  { id: 'braze', label: 'Braze', url: 'https://mcp.braze.com/mcp' },
  { id: 'canva', label: 'Canva', url: 'https://mcp.canva.com/mcp' },
  { id: 'contentful', label: 'Contentful', url: 'https://mcp.contentful.com/mcp' },
  { id: 'customerio', label: 'Customer.io', url: 'https://mcp.customer.io/mcp' },
  { id: 'figma', label: 'Figma', url: 'https://mcp.figma.com/mcp' },
  { id: 'hubspot', label: 'HubSpot', url: 'https://mcp.hubspot.com', needsClient: true },
  { id: 'klaviyo', label: 'Klaviyo', url: 'https://mcp.klaviyo.com/mcp' },
  { id: 'monday', label: 'monday.com', url: 'https://mcp.monday.com/mcp' },
  { id: 'notion', label: 'Notion', url: 'https://mcp.notion.com/mcp' },
  { id: 'sanity', label: 'Sanity', url: 'https://mcp.sanity.io' },
  { id: 'slack', label: 'Slack', url: 'https://mcp.slack.com/mcp', needsClient: true },
  { id: 'webflow', label: 'Webflow', url: 'https://mcp.webflow.com/mcp' },
];
