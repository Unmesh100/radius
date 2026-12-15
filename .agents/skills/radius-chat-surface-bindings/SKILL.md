---
name: radius-chat-surface-bindings
description: Use when implementing, debugging, or reviewing Radius Browser chat surfaces in `radius/src/renderer/features/chat`, especially sidechat, `radius://chat` pages, newtab composers, conversation routing, surface bindings, page-context attachments, or bugs where messages, drafts, or attachments appear shared between sidechat and chat pages.
---

# Radius Chat Surface Bindings

## Overview

Use this skill for Radius Browser chat UX and routing work. The core mental model is:

- Conversations are portable transcripts.
- Surfaces bind explicitly to conversations.
- Browser pages provide context.
- Draft text, composer queues, and unsent attachments belong to the mounted surface.

## Important Files

- `radius/src/renderer/features/chat/host/browser-shell-chat-host.tsx`: chat host state, conversation creation, tab bindings, and sidechat browser-view bindings.
- `radius/src/renderer/features/chat/components/chat-surface.tsx`: shared surface and composer components.
- `radius/src/renderer/internal-pages/chat/use-chat-page-draft.ts`: surface-local text subscription and draft persistence.
- `radius/src/renderer/internal-pages/chat/main.tsx`: internal `radius://chat` page renderer with surface-scoped composer and attachment state.
- `radius/src/renderer/features/chat/input/browser-shell-page-attachment.tsx`: current-page cards and implicit page-context attachment rules.
- `radius/test/chat-conversations/docked-chat-button-contract.test.ts`: source contracts for sidechat visibility, chat-page routing, and surface ownership.

## Binding Rules

- Treat `activeConversationIdByBrowserViewId` as the sidechat binding. It is keyed by browser-view id and should be written with `sideChatSurfaceBinding(...)`.
- Treat `activeConversationIdByBrowserTabId` and tab extras as the chat-page/tab binding. They should be written with `chatPageSurfaceBinding(...)`.
- Opening sidechat may read the focused browser view for context, but it must not implicitly rewrite the `radius://chat` page's active tab conversation.
- Opening or selecting a chat page must not overwrite the sidechat browser-view conversation merely because that tab is visible.
- Sidechat-to-chat-page is an explicit surface switch: open a chat split/page for the same conversation id, then close sidechat if the UX calls for it.
- If the same conversation is intentionally open in two surfaces, the transcript can be shared. Draft input and unsent attachments should remain local to each surface.
- Installing an internal-page bridge can synchronously deliver its current ready state and publish a new host snapshot. Reserve its WebContents ownership before installation; retire late-returning cleanup handles if that lifetime was released or replaced.
- Gate route-local state restoration on an actual conversation-id transition before any setter. Attachment/snapshot callback identity changes are not route changes and must not reset drafts or cause a React update loop. The behavioral regression is `test/chat-conversations/chat-page-route-change.test.tsx`.
- All non-empty tab URLs can be page context. Do not blanket-filter `radius://` URLs from page cards or mentionable tabs.

## Implementation Checklist

1. Before changing behavior, identify which surface is being edited: sidechat (`sidechat:<browserViewId>`), chat page (`chat-page:<browserTabId>`), or internal newtab/start composer.
2. For sidechat create/open paths, use the surface-binding opener that does not bind the conversation to a browser tab.
3. For chat-page routing, use tab-bound selection helpers and keep `setActiveConversation` scoped to the tab binding.
4. Keep page attachment cards above the message input and ensure sends snapshot page references into sent-message metadata.
5. Keep composer state surface-local when changing draft or attachment behavior.
6. Update the contract test when changing the mental model, not only the implementation.

## Verification

Run focused checks from the repo root after edits:

```sh
cd radius && pnpm exec eslint src/renderer/features/chat/host/browser-shell-chat-host.tsx src/renderer/features/chat/components/chat-surface.tsx src/renderer/internal-pages/chat/use-chat-page-draft.ts test/chat-conversations/docked-chat-button-contract.test.ts --max-warnings=0
cd radius && pnpm exec tsc --noEmit --pretty false
cd radius && pnpm exec tsx --test --test-name-pattern "sidechat opened from a chat page creates a separate browser-view conversation|chat URL cells promote route ids into the active conversation surface" test/chat-conversations/docked-chat-button-contract.test.ts
cd radius && pnpm exec tsx --test test/chat-input/image-attachments.test.ts test/chat-surface/chat-surface-helpers.test.ts test/chat-input/draft-input-persistence.test.ts
```

Run React Doctor after React changes:

```sh
cd radius && npx -y react-doctor@latest . --verbose --scope changed
```

The full `docked-chat-button-contract.test.ts` file may contain unrelated source-contract failures on active branches; prefer the targeted sidechat/chat-page pattern above unless updating the whole file.
