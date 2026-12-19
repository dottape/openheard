import { profile } from "@openheard/db/community";

// Presentation overlays apply only to boards the workspace has already returned.
export function communityCategory(workspaceId: string, boardId: string) {
  return workspaceId === "default" ? profile.categories.find(category => category.id === boardId) : undefined;
}

export function categoryBoard<T extends { id: string; name: string }>(workspaceId: string, board: T) {
  const name = communityCategory(workspaceId, board.id)?.name;
  return name ? { ...board, name } : board;
}
