/**
 * The agent panel's own chats' client, as the local API names it:
 * "Claude Code, timesheet chat". The window tells its writes apart by it,
 * and names them by the agent alone.
 */
export const CHAT_CLIENT_SUFFIX = ", timesheet chat";

export const isChatClient = (client: { name: string }) =>
  client.name.endsWith(CHAT_CLIENT_SUFFIX);

/** The agent's own name, such as "Claude Code", for a chat's client. */
export const chatAgentName = (client: { name: string }) =>
  isChatClient(client)
    ? client.name.slice(0, -CHAT_CLIENT_SUFFIX.length)
    : client.name;
