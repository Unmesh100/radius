import { fileURLToPath, URL } from 'node:url'
import { buildRadiusViteAliases, RADIUS_VITE_DEDUPE, RADIUS_VITE_RESOLVE_EXTENSIONS } from '../../build/radius-vite-aliases.ts'
const root = fileURLToPath(new URL('../../../', import.meta.url))
export default {
  root,
  // Match Vite's production JSX runtime, including shared brand icons.
  esbuild: { jsx: 'automatic' },
  // Exercise the same shared renderers and UI adapters as the Radius build.
  resolve: {
    alias: buildRadiusViteAliases({
      rootDir: `${root}/radius`, packagesDir: `${root}/packages`,
      stubsDir: `${root}/radius/src/renderer/shared/inspector-stubs`,
      prependAliases: [
        // Resolve the icon module identically in Radius tests and shared UI.
        { find: '@lobehub/icons', replacement: `${root}/packages/chat-ui/node_modules/@lobehub/icons` },
        { find: '@main', replacement: `${root}/radius/src/main` },
        // The hook needs only QuestionPrompt; avoid loading unrelated optional tools.
        { find: '@inspector/chat-ui/tools', replacement: `${root}/packages/chat-ui/src/tools/QuestionPrompt.tsx` },
        { find: 'react-dom', replacement: `${root}/radius/node_modules/react-dom` },
        { find: 'react', replacement: `${root}/radius/node_modules/react` },
        // React 19 provides this hook natively; the CJS compatibility shim would
        // otherwise require Base UI's separate pnpm peer instead of this alias.
        { find: /^use-sync-external-store\/shim$/, replacement: `${root}/radius/node_modules/react` },
        // The test root is the monorepo; the production root is radius/.
        ...['prosemirror-state', 'prosemirror-model', 'prosemirror-view', 'prosemirror-transform']
          .map((find) => ({ find, replacement: `${root}/radius/node_modules/${find}` })),
      ],
    }),
    dedupe: [...RADIUS_VITE_DEDUPE],
    extensions: [...RADIUS_VITE_RESOLVE_EXTENSIONS],
  },
  test: {
    // Keep Base UI on the same React instance as the aliased Radius renderer.
    setupFiles: ['@withturnstile/select/vitest-setup', 'radius/test/chat-surface/vitest-setup.mjs'],
    server: { deps: { inline: [/@base-ui\//, /@floating-ui\//] } },
    include: [
    'radius/test/chat-surface/model-favorites.test.tsx',
    'radius/test/chat-surface/composer-keybindings.test.tsx',
    'radius/test/chat-surface/composer-keybindings-recovery.test.tsx',
    'radius/test/chat-surface/composer-settings-bridge.test.tsx',
    'radius/test/chat-surface/worktree-setup-status.test.tsx',
    'radius/test/chat-surface/project-git-branch-sync-debug.test.ts',
    'radius/test/chat-surface/ime-composition-keys.test.tsx',
    'radius/test/settings/project-settings-sync.test.tsx',
    'packages/chat-ui/src/composer/__tests__/TipTapEditor*.test.tsx',
    'packages/chat-ui/src/tools/Edit/__tests__/Presentation.test.tsx',
    'radius/test/terminal/terminal-tabs-header.test.tsx',
    'packages/chat-ui/src/components/__tests__/SystemNoticeView.test.tsx',
    'packages/chat-ui/src/markdown/__tests__/assistantMarkdownComponents.test.tsx',
    'packages/chat-ui/src/UserMessage/__tests__/UserMessage.copy.test.tsx',
    'packages/chat-core/src/__tests__/StreamingSessionService.test.ts',
    'radius/test/chat-surface/codex-model-dropdown.test.tsx',
    'radius/test/chat-surface/codex-native-activity.test.tsx',
    'radius/test/chat-surface/codex-subagent-workspace.test.tsx',
    'radius/test/chat-surface/subagent-chat-surface.test.tsx',
    'radius/test/chat-surface/model-catalog-delivery.test.tsx',
    'radius/test/chat-surface/agent-auth-model-availability.test.tsx',
    'radius/test/chat-surface/agent-connect-gate.test.tsx',
    'radius/test/chat-surface/stale-resume-gate.test.tsx',
    'packages/chat-ui/src/composer/__tests__/ModelSelector.test.tsx',
    'packages/chat-ui/src/composer/__tests__/ChatInput.test.tsx',
    'packages/chat-ui/src/composer/__tests__/T3RuntimePicker.test.tsx',
    'packages/chat-ui/src/composer/__tests__/QueuedMessagesPanel.test.tsx',
    'packages/chat-ui/src/composer/__tests__/PreSendNoticePanel.test.tsx',
    'packages/chat-ui/src/tools/__tests__/codex-command-output.test.tsx',
    'packages/chat-ui/src/agent-items/__tests__/SharedInterleavedExploreView.test.tsx',
    'radius/test/chat-surface/async-question-flow.test.tsx',
    'radius/test/chat-surface/chat-history-streaming.test.tsx',
    'packages/chat-ui/src/hooks/__tests__/useStreamingDrain*.test.tsx',
    'packages/chat-ui/src/__tests__/streamingDrainController.test.ts',
    'packages/chat-ui/src/markdown/__tests__/MarkdownMessage.streaming.test.tsx',
    'radius/test/chat-surface/claude-question-ui.test.tsx',
    'radius/test/chat-surface/claude-file-streaming.test.tsx',
    'radius/test/chat-surface/question-steer-race.test.tsx',
    'radius/test/chat-surface/queued-steer-presentation.test.tsx',
    'radius/test/chat-surface/queued-send.test.ts',
    'radius/test/chat-surface/chat-page-queue.test.tsx',
    'radius/test/chat-surface/first-chat-submit-editor.test.tsx',
    'packages/chat-ui/src/tools/__tests__/QuestionPrompt.test.tsx',
    'packages/chat-ui/src/tools/__tests__/PermissionApproval.test.tsx',
    'packages/chat-ui/src/tools/__tests__/tool-card-toggles.test.tsx',
    'packages/chat-ui/src/tools/__tests__/todos-status.test.tsx',
    'packages/chat-ui/src/shells/__tests__/ChatScrollableTranscript.actions.test.tsx',
    'packages/chat-ui/src/shells/__tests__/ChatScrollableTranscript.compaction.test.tsx',
    'packages/chat-ui/src/shells/__tests__/ChatScrollableTranscript.footer.test.tsx',
    'packages/chat-ui/src/visualization/__tests__/VisualizationPreview.capabilities.test.tsx',
    'packages/chat-ui/src/shells/__tests__/ChatScrollableTranscript.background-steer.test.tsx',
    'packages/chat-ui/src/shells/__tests__/ChatScrollableTranscript.virtual-anchor-loop.test.tsx',
    'packages/chat-core/src/__tests__/chat-turn-render-manifest.test.ts',
    'packages/chat-core/src/__tests__/canonical-radius-events.test.ts',
    'packages/chat-core/src/__tests__/plan-step-status.test.ts',
    'packages/chat-core/src/__tests__/shell-command-summary.test.ts',
    'packages/chat-ui/src/shells/__tests__/chatTurnDeterministicLayout.test.ts',
    'packages/chat-ui/src/shells/__tests__/chatTurnSteeringPresentation.test.ts',
    'packages/chat-ui/src/shells/__tests__/chatTurnVirtualization.test.ts',
    'packages/chat-ui/src/markdown/__tests__/normalizeCodeFences.test.ts',
  ] },
}
