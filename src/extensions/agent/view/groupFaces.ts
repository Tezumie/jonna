// The faces of a chat's agents as elements (D234): a group's stacked, a chat's own in its
// state, a group chat's header. Who the members are is groupChat.ts's; drawing them is here.

import { MAIN_MEMBER } from "../../../core/agent/groupChat";
import { type FaceState, agentFace as faceElement, faceGroup } from "../../../ui/AgentFace";
import { setTooltip } from "../../../ui/Tooltip";
import { chatModelKey } from "../chatAgentModel";
import { memberInfo, memberNames, soloSpeaker } from "../groupChat";
import type { AgentSession } from "../session";

/** The faces of a group's members, stacked (the chat's header, its row, the composer). */
export function groupFaces(names: readonly string[], size: number): HTMLElement {
  return names.length === 1
    ? faceElement(memberInfo(names[0] ?? MAIN_MEMBER).face, { size })
    : faceGroup(
        names.map((n) => memberInfo(n).face),
        size,
      );
}

/**
 * A chat's face (D234): its agents' faces in a group chat, else the agent it's with, in
 * `state` (the chat's tab, so open chats tell apart at a glance).
 */
export function chatFaceElement(
  session: AgentSession,
  size: number,
  state?: FaceState,
): HTMLElement {
  const members = session.members.peek();
  if (members.length) return groupFaces(members, size);
  const info = memberInfo(soloSpeaker(session.chatMode.peek()));
  // A model logo is this chat's model's, as in its message box and header, not the default
  // model's: a chat's tab showed the logo of whatever agent was picked last, in any chat (D572).
  const face =
    info.face.model !== undefined
      ? { ...info.face, model: chatModelKey(session) ?? "" }
      : info.face;
  return faceElement(face, { size, ...(state && { state }) });
}

/** A group chat's header: its agents' faces, their names in the tooltip. */
export function showGroupFaces(slot: HTMLElement, names: readonly string[]): void {
  slot.replaceChildren(groupFaces(names, 20));
  setTooltip(slot, `Group chat: ${memberNames(names)}`);
}
