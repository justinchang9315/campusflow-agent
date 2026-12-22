// Keep unsent text scoped to each conversation in the current page session.
const drafts = new Map<string, string>();

export function readChatDraft(conversationId: string): string {
  return drafts.get(conversationId) ?? "";
}

export function saveChatDraft(conversationId: string, text: string) {
  if (text) drafts.set(conversationId, text);
  else drafts.delete(conversationId);
}

export function clearChatDrafts() {
  drafts.clear();
}
