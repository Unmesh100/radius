// Copyright (c) 2026 The Electron Authors
// Use of this source code is governed by the MIT license that can be
// found in the LICENSE file.

#ifndef ELECTRON_SHELL_BROWSER_NATIVE_BROWSER_BRIDGE_NATIVE_BROWSER_BRIDGE_H_
#define ELECTRON_SHELL_BROWSER_NATIVE_BROWSER_BRIDGE_NATIVE_BROWSER_BRIDGE_H_

#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

// Public, versioned C ABI. No C++/Swift layout, V8, Mojo, or renderer object
// crosses this boundary. Host functions require the browser UI thread; immutable
// catalog view/release functions can run on any thread. Never use a host after close.
typedef struct ElectronNativeBrowserHost ElectronNativeBrowserHost;
typedef struct ElectronNativeBrowserCatalog ElectronNativeBrowserCatalog;
typedef struct ElectronNativeBrowserNavigation ElectronNativeBrowserNavigation;
typedef struct ElectronNativeBrowserLayout ElectronNativeBrowserLayout;
typedef struct ElectronNativeBrowserRestorePlan ElectronNativeBrowserRestorePlan;
typedef struct ElectronNativeBrowserRestoreResult ElectronNativeBrowserRestoreResult;
typedef struct ElectronNativeBrowserSession ElectronNativeBrowserSession;
typedef uint32_t ElectronNativeBrowserStatus;
enum {
  ELECTRON_NATIVE_BROWSER_OK = 0,
  ELECTRON_NATIVE_BROWSER_INVALID_ARGUMENT = 1,
  ELECTRON_NATIVE_BROWSER_WRONG_THREAD = 2,
  ELECTRON_NATIVE_BROWSER_UNAVAILABLE = 3,
  ELECTRON_NATIVE_BROWSER_WINDOW_CLOSED = 4,
  ELECTRON_NATIVE_BROWSER_STALE_REVISION = 5,
  ELECTRON_NATIVE_BROWSER_WRONG_WINDOW = 6,
  ELECTRON_NATIVE_BROWSER_UNKNOWN_TAB = 7,
  ELECTRON_NATIVE_BROWSER_MUTATION_FAILED = 8,
  ELECTRON_NATIVE_BROWSER_BUSY = 9,
  ELECTRON_NATIVE_BROWSER_COMMAND_CONFLICT = 10,
  ELECTRON_NATIVE_BROWSER_COMMAND_EXPIRED = 11,
  ELECTRON_NATIVE_BROWSER_UNKNOWN_GROUP = 12,
  ELECTRON_NATIVE_BROWSER_PENDING = 13,
  ELECTRON_NATIVE_BROWSER_CANCELLED = 14,
  ELECTRON_NATIVE_BROWSER_BEFOREUNLOAD_CANCELLED = 15,
  ELECTRON_NATIVE_BROWSER_LIMIT_EXCEEDED = 16
};

enum {
  ELECTRON_NATIVE_BROWSER_ABI_V1 = 1,
  ELECTRON_NATIVE_BROWSER_CAP_ACTIVATE = 1 << 0,
  ELECTRON_NATIVE_BROWSER_CAP_MODEL_OBSERVATION = 1 << 1,
  ELECTRON_NATIVE_BROWSER_CAP_TAB_CATALOG = 1 << 2,
  ELECTRON_NATIVE_BROWSER_CAP_CREATE = 1 << 3,
  ELECTRON_NATIVE_BROWSER_CAP_CLOSE = 1 << 4,
  ELECTRON_NATIVE_BROWSER_CAP_VIEWPORTS = 1 << 5,
  ELECTRON_NATIVE_BROWSER_CAP_NAVIGATION_STATE = 1 << 6,
  ELECTRON_NATIVE_BROWSER_CAP_VIEWPORT_BLUR = 1 << 7,
  ELECTRON_NATIVE_BROWSER_CAP_NAVIGATION_DECISIONS = 1 << 8,
  ELECTRON_NATIVE_BROWSER_CAP_NAVIGATION_COMMANDS = 1 << 9,
  ELECTRON_NATIVE_BROWSER_CAP_LAYOUT = 1 << 10,
  ELECTRON_NATIVE_BROWSER_CAP_REORDER = 1 << 11,
  ELECTRON_NATIVE_BROWSER_CAP_PIN = 1 << 12,
  ELECTRON_NATIVE_BROWSER_CAP_GROUP_MOVE = 1 << 13,
  ELECTRON_NATIVE_BROWSER_CAP_GROUP_PROPERTIES = 1 << 14,
  ELECTRON_NATIVE_BROWSER_CAP_GROUP_CREATE = 1 << 15,
  ELECTRON_NATIVE_BROWSER_CAP_CREATE_AFTER = 1 << 16,
  ELECTRON_NATIVE_BROWSER_CAP_DUPLICATE = 1 << 17,
  ELECTRON_NATIVE_BROWSER_CAP_RESTORE = 1 << 18,
  ELECTRON_NATIVE_BROWSER_CAP_SESSION_CAPTURE = 1 << 19,
  ELECTRON_NATIVE_BROWSER_CAP_VIEWPORT_CORNERS = 1 << 20,
  ELECTRON_NATIVE_BROWSER_CAP_PANE_DRAG = 1 << 21, // Reserved legacy frame layout.
  ELECTRON_NATIVE_BROWSER_CAP_PANE_DRAG_CHROME = 1 << 22,
  ELECTRON_NATIVE_BROWSER_CAP_PANE_SIDEBAR = 1 << 23,
  ELECTRON_NATIVE_BROWSER_CAP_PANE_INSERTION = 1 << 24,
  ELECTRON_NATIVE_BROWSER_CAP_PANE_PREVIEWS = 1 << 25,
  ELECTRON_NATIVE_BROWSER_CAP_PANE_COLORS = 1 << 26,
  ELECTRON_NATIVE_BROWSER_CAP_PANE_TRANSITION = 1 << 27,
  ELECTRON_NATIVE_BROWSER_CAP_PANE_RESIZE_HANDOFF = 1 << 28
};

typedef struct ElectronNativeBrowserStateV1 {
  uint64_t model_revision;
  uint64_t layout_revision;
  int32_t window_session_id;
  int32_t active_web_contents_id;
  uint32_t tab_count;
  uint32_t reserved;
} ElectronNativeBrowserStateV1;

typedef struct ElectronNativeBrowserActivateV1 {
  // Nonzero and increasing per handle. A repeated id must have identical
  // fields. The last 64 outcomes (including rejected fences) can be replayed;
  // older ids fail EXPIRED rather than executing again. No cross-crash journal
  // is implied. BUSY/WRONG_THREAD/INVALID_ARGUMENT do not consume an id.
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  int32_t web_contents_id;
  uint32_t reserved;  // Must be zero.
} ElectronNativeBrowserActivateV1;

typedef struct ElectronNativeBrowserCommandResultV1 {
  ElectronNativeBrowserStatus status;
  uint32_t changed;
  uint32_t replayed;
  uint32_t reserved;
  ElectronNativeBrowserStateV1 state;
} ElectronNativeBrowserCommandResultV1;

enum {
  ELECTRON_NATIVE_CREATE_ACTIVE = 1 << 0,
  ELECTRON_NATIVE_CREATE_PINNED = 1 << 1,
  ELECTRON_NATIVE_CREATE_MUTED = 1 << 2,
  ELECTRON_NATIVE_BROWSER_MAX_URL_BYTES = 2 * 1024 * 1024
};
typedef struct ElectronNativeBrowserCreateV1 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  const uint8_t* url;
  uint64_t url_length;
  int32_t index;  // -1 append; otherwise native insertion index (engine clamps).
  int32_t opener_web_contents_id;  // -1 none; explicit same-window holder id.
  // -1 none, positive existing same-window group. As in native Create(), pinning
  // takes precedence and suppresses group membership.
  int32_t native_group_id;
  uint32_t flags;
} ElectronNativeBrowserCreateV1;

// Create an unpinned, ungrouped tab after the source's complete native group or
// split. A pinned source places it at the start of the unpinned region. No
// source group/opener is inherited. create.index and create.native_group_id
// must be -1, and CREATE_PINNED must be clear; an explicit opener is independent
// of placement. The engine resolves the anchor under the shown revision fence.
typedef struct ElectronNativeBrowserCreateAfterV1 {
  ElectronNativeBrowserCreateV1 create;
  int32_t after_web_contents_id;
  uint32_t reserved;  // Must be zero.
} ElectronNativeBrowserCreateAfterV1;
enum { ELECTRON_NATIVE_DUPLICATE_ACTIVE = 1 << 0 };
// Clone one WebContents, including Chromium navigation history. Grouped clones
// append inside the source group; otherwise insert after the complete source
// split. Preserve native group/pin/user-mute/opener/metadata;
// the clone is not a split member. No URL recreation or post-clone Swift repair.
typedef struct ElectronNativeBrowserDuplicateV1 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  int32_t web_contents_id;
  uint32_t flags;  // Only DUPLICATE_ACTIVE; zero preserves selection.
} ElectronNativeBrowserDuplicateV1;
typedef struct ElectronNativeBrowserCreateResultV1 {
  ElectronNativeBrowserCommandResultV1 command;
  // Preserve a committed id even if the window closes before state readback.
  // Callers must not equate a non-OK status with "no mutation happened".
  int32_t created_web_contents_id;  // <= 0 means no created tab.
  uint32_t reserved;
} ElectronNativeBrowserCreateResultV1;

enum {
  ELECTRON_NATIVE_BROWSER_MAX_RESTORE_BYTES = 4 * 1024 * 1024,
  ELECTRON_NATIVE_BROWSER_MAX_RESTORE_TABS = 5000,
  ELECTRON_NATIVE_BROWSER_MAX_SESSION_FAVICONS = 1000,
  ELECTRON_NATIVE_RESTORE_ALLOW_POPUPS = 1 << 0,
  ELECTRON_NATIVE_RESTORE_ALLOW_CHROME_HISTORY = 1 << 1,
  ELECTRON_NATIVE_RESTORE_ALLOW_CHROME_SETTINGS = 1 << 2,
  ELECTRON_NATIVE_RESTORE_ALLOW_CHROME_WEBUI = 1 << 3
};
// The immutable plan is prepared off the UI thread from saved engine-session
// data, not a renderer command or a live workspace projection. Keep it alive
// throughout restore_window. It never selects a profile or installs a preload.
typedef struct ElectronNativeBrowserRestoreV1 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  const ElectronNativeBrowserRestorePlan* plan;
  uint32_t max_tabs;  // 0..MAX_RESTORE_TABS; skipped tabs are explicit failures.
  uint32_t flags;
} ElectronNativeBrowserRestoreV1;

typedef struct ElectronNativeBrowserRestoreResultViewV1 {
  uint32_t struct_size;
  uint32_t abi_version;
  ElectronNativeBrowserCommandResultV1 command;
  // One entry per prepared input tab, including zero for a failed/skipped tab.
  // Retain committed identities even on partial failure or failed state readback.
  // Empty for rejection before entering the engine. Never compact this array.
  const int32_t* restored_ids_by_tab_index;
  uint64_t tab_count;
  // Bounded engine diagnostics/data, never a replacement browser projection.
  const uint8_t* diagnostics_json;
  uint64_t diagnostics_length;
  // Value encoding can fail independently after an engine commit. Keep the
  // command receipt and aligned IDs intact; this is never retry permission.
  ElectronNativeBrowserStatus diagnostics_status;
  uint32_t has_data;  // 0 before engine entry; 1 also for an empty restore.
} ElectronNativeBrowserRestoreResultViewV1;

enum {
  ELECTRON_NATIVE_SESSION_OFF_THE_RECORD = 1 << 0,
  ELECTRON_NATIVE_SESSION_HAS_POST_HISTORY = 1 << 0,
  ELECTRON_NATIVE_SESSION_FAVICONS_TRUNCATED = 1 << 1,
  ELECTRON_NATIVE_SESSION_EXTERNAL_OPENER = 1 << 2
};
// Read-only snapshot in the current saved URL/title history format. This is
// not complete Chromium PageState/POST serialization; warnings cannot be
// silently ignored by a persistence coordinator. Captured IDs are aligned
// with saved input keys, never a replacement live browser model.
typedef struct ElectronNativeBrowserSessionViewV1 {
  uint32_t struct_size;
  uint32_t abi_version;
  ElectronNativeBrowserStateV1 state;
  uint64_t presentation_revision;
  uint32_t flags;
  ElectronNativeBrowserStatus encoding_status;
  const int32_t* web_contents_ids;
  uint64_t tab_count;
  const uint8_t* session_json;
  uint64_t session_length;
  uint32_t warnings;
  uint32_t reserved;
} ElectronNativeBrowserSessionViewV1;

typedef struct ElectronNativeBrowserCloseV1 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  int32_t web_contents_id;
  uint32_t reserved;
} ElectronNativeBrowserCloseV1;

enum { ELECTRON_NATIVE_BROWSER_MAX_REORDER_TABS = 4096 };
// Reorders within one existing pin/group container only. Membership, selection
// and split topology are preserved. IDs are borrowed for this synchronous call;
// their order is ignored for placement but retained verbatim for replay identity.
// Partial splits, cross-container moves and cuts inside another split/group are
// rejected before mutation. Pin/group transitions require a different primitive.
typedef struct ElectronNativeBrowserReorderV1 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  const int32_t* web_contents_ids;
  uint64_t count;
  int32_t index;  // Exact native index AFTER removing the moving tabs; no clamp.
  uint32_t reserved;
} ElectronNativeBrowserReorderV1;
enum { ELECTRON_NATIVE_PIN_PINNED = 1 << 0 };
// Pin/unpin the source's entire native split collection (or just the source
// when unsplit). Chromium owns expansion, ungrouping on pin, order and selection.
// Exact after-removal index, or -1 for end-of-pinned/start-of-normal on a state
// change and no movement when already in the requested state. No silent clamp.
// Explicit placement cannot cut a split/group or move an unchanged unpinned
// group member outside its group. Failed readback may follow a mutation.
typedef struct ElectronNativeBrowserPinV1 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  int32_t web_contents_id;
  int32_t index;
  uint32_t flags;
  uint32_t reserved;
} ElectronNativeBrowserPinV1;
// Move the source's complete native split collection into an existing live
// group, or out to the ungrouped normal strip (-1). Joining unpins the whole
// collection natively. Ungrouping a still-pinned source is invalid: use PIN.
// Exact index AFTER removing the source collection; no silent clamping, cuts
// through split/group collections, or moving an entire destination group.
// Empty/project-group creation and whole-group moves are separate operations.
typedef struct ElectronNativeBrowserGroupMoveV1 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  int32_t web_contents_id;
  int32_t native_group_id;
  int32_t index;
  uint32_t reserved;
} ElectronNativeBrowserGroupMoveV1;

enum {
  ELECTRON_NATIVE_GROUP_TITLE = 1 << 0,
  ELECTRON_NATIVE_GROUP_COLOR = 1 << 1,
  ELECTRON_NATIVE_GROUP_COLLAPSED = 1 << 2,
  ELECTRON_NATIVE_BROWSER_MAX_GROUP_TITLE_BYTES = 64 * 1024
};
// Patch existing live native group visuals only. Unspecified scalar fields must
// be zero and unspecified title must have zero length. Title is bounded UTF-8
// without NUL; an explicitly empty title clears it. Colors match catalog 0..8.
// The caller supplies readable title bytes for the synchronous call. Native
// code copies them before mutation; receipts retain exact owned bytes.
typedef struct ElectronNativeBrowserGroupPropertiesV1 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  int32_t native_group_id;
  uint32_t fields;
  uint32_t color;
  uint32_t collapsed;
  const char* title;
  uint64_t title_length;
} ElectronNativeBrowserGroupPropertiesV1;
// Create a populated native group from the requested sources, expanding every
// source to its complete split collection. Duplicates/foreign IDs are rejected.
// Native order is retained within the group; pinned members unpin as complete
// collections. index=-1 uses Chromium's default group placement; otherwise it
// is an exact AFTER-removal normal-strip index, never a split/group cut.
// Initial visuals use the same optional field mask as update_group; zero mask
// preserves Chromium defaults. Group creation follows Chromium's selection
// semantics (it may deselect nonactive grouped tabs), not a Swift repair.
typedef struct ElectronNativeBrowserGroupCreateV1 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  const int32_t* web_contents_ids;
  uint64_t count;
  const char* title;
  uint64_t title_length;
  int32_t index;
  uint32_t fields;
  uint32_t color;
  uint32_t collapsed;
} ElectronNativeBrowserGroupCreateV1;
typedef struct ElectronNativeBrowserGroupCreateResultV1 {
  ElectronNativeBrowserCommandResultV1 command;
  // Preserve a known group id even after a later placement/visual/readback
  // failure. <=0 means unknown/not created, not proof that nothing mutated.
  int32_t created_native_group_id;
  uint32_t reserved;
} ElectronNativeBrowserGroupCreateResultV1;
enum {
  ELECTRON_NATIVE_CLOSE_COMPLETED = 0,
  ELECTRON_NATIVE_CLOSE_CONFIRMATION_REQUIRED = 1
};
typedef struct ElectronNativeBrowserCloseEventV1 {
  uint64_t command_id;
  uint32_t kind;
  uint32_t reserved;
  ElectronNativeBrowserCommandResultV1 result;
} ElectronNativeBrowserCloseEventV1;
// Borrowed event; UI-thread delivery is always deferred until after close_tab
// returns. A confirmation must be answered explicitly through reply_close;
// there is no renderer/default-accept fallback for a native close.
typedef void (*ElectronNativeBrowserCloseObserverV1)(
    void* context, const ElectronNativeBrowserCloseEventV1* event);

enum {
  ELECTRON_NATIVE_VIEWPORT_VISIBLE = 1 << 0,
  ELECTRON_NATIVE_BROWSER_MAX_VIEWPORTS = 4096
};
// Integer device-independent coordinates relative to the window content's
// top-left origin, matching the fork's supported BrowserWindow Viewport API.
typedef struct ElectronNativeBrowserViewportV1 {
  int32_t web_contents_id;
  int32_t x;
  int32_t y;
  int32_t width;
  int32_t height;
  uint32_t flags;
} ElectronNativeBrowserViewportV1;
typedef struct ElectronNativeBrowserViewportStateV1 {
  uint64_t revision;  // Presentation/lease fence, not a tab-model revision.
  uint32_t count;     // Managed viewport slots, not browser tab count.
  uint32_t owned;     // Exclusive native lease belongs to this handle.
} ElectronNativeBrowserViewportStateV1;
typedef struct ElectronNativeBrowserPresentV1 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  uint64_t expected_viewport_revision;
  const ElectronNativeBrowserViewportV1* viewports;  // Borrowed for this call.
  uint64_t count;  // Empty replaces the current set with no viewports.
} ElectronNativeBrowserPresentV1;
// Capability-gated V2 records; V1 sizes and behavior remain unchanged (square).
// Clockwise integer DIP radii. Each value is bounded to 4096; the compositor
// clamps overlapping corners to the viewport size. Zero removes clipping.
typedef struct ElectronNativeBrowserViewportV2 {
  ElectronNativeBrowserViewportV1 viewport;
  uint32_t top_left;
  uint32_t top_right;
  uint32_t bottom_right;
  uint32_t bottom_left;
} ElectronNativeBrowserViewportV2;
typedef struct ElectronNativeBrowserPresentV2 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  uint64_t expected_viewport_revision;
  const ElectronNativeBrowserViewportV2* viewports;
  uint64_t count;
} ElectronNativeBrowserPresentV2;
typedef struct ElectronNativeBrowserFocusV1 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  uint64_t expected_viewport_revision;
  int32_t web_contents_id;  // Must already be active and visibly hosted.
  uint32_t reserved;
} ElectronNativeBrowserFocusV1;
typedef struct ElectronNativeBrowserBlurV1 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  uint64_t expected_viewport_revision;
  int32_t web_contents_id;  // Visibly hosted; selection is not changed.
  uint32_t reserved;  // Must be zero.
} ElectronNativeBrowserBlurV1;
typedef struct ElectronNativeBrowserViewportResultV1 {
  ElectronNativeBrowserCommandResultV1 command;
  ElectronNativeBrowserViewportStateV1 viewport;
} ElectronNativeBrowserViewportResultV1;

// State is borrowed only for this callback. Notification is coalesced onto the
// next browser UI task, never invoked from inside a tab-model observer/mutation.
// The callback may replace itself, issue a command, or close its host. Replacing
// it with NULL and close both cancel future delivery to the old context.
// The compact observer carries only model/layout counters and can coalesce
// additional invalidations. Use observe_catalog for a presentation revision;
// equal compact counters do not imply that titles/loading state are unchanged.
typedef void (*ElectronNativeBrowserObserverV1)(
    void* context,
    ElectronNativeBrowserStatus status,
    const ElectronNativeBrowserStateV1* state);

// Tokens preserve the engine's full identity, without string formatting or a
// truncated/hash-derived replacement. All-zero means absent on tab records.
typedef struct ElectronNativeBrowserTokenV1 {
  uint64_t high;
  uint64_t low;
} ElectronNativeBrowserTokenV1;
typedef struct ElectronNativeBrowserTextV1 {
  uint64_t offset;
  uint64_t length;
} ElectronNativeBrowserTextV1;
enum {
  ELECTRON_NATIVE_LAYOUT_LEAF = 0,
  ELECTRON_NATIVE_LAYOUT_HORIZONTAL = 1,
  ELECTRON_NATIVE_LAYOUT_VERTICAL = 2,
  ELECTRON_NATIVE_BROWSER_MAX_LAYOUT_NODES = 32768,
  ELECTRON_NATIVE_BROWSER_MAX_LAYOUT_DEPTH = 128,
  ELECTRON_NATIVE_BROWSER_MAX_LAYOUT_TEXT_BYTES = 8 * 1024 * 1024
};
// IDs are the fork's exact UTF-8 slot/cell/split IDs, not generated identities.
// metadata_json is optional opaque product data, never authority for topology;
// zero length means absent (explicit JSON null remains the four-byte "null").
typedef struct ElectronNativeBrowserLayoutSlotV1 {
  ElectronNativeBrowserTextV1 id;
  ElectronNativeBrowserTextV1 metadata_json;
  uint32_t root_node_index;
  uint32_t reserved;
} ElectronNativeBrowserLayoutSlotV1;
typedef struct ElectronNativeBrowserLayoutNodeV1 {
  ElectronNativeBrowserTextV1 id;
  ElectronNativeBrowserTextV1 metadata_json;
  uint32_t first_child;
  uint32_t child_count;
  int32_t web_contents_id;  // positive for a leaf, -1 for a split.
  uint32_t kind;
} ElectronNativeBrowserLayoutNodeV1;
typedef struct ElectronNativeBrowserLayoutChildV1 {
  uint32_t node_index;
  uint32_t has_size;  // 0 for absent sizes, 1 for an explicit positive weight.
  double size;  // Exact engine weight, not normalized by the bridge.
} ElectronNativeBrowserLayoutChildV1;
typedef struct ElectronNativeBrowserLayoutViewV1 {
  ElectronNativeBrowserStateV1 state;
  uint64_t presentation_revision;
  uint64_t slot_count;
  uint64_t node_count;
  uint64_t child_count;
  uint64_t utf8_length;
  const ElectronNativeBrowserLayoutSlotV1* slots;
  const ElectronNativeBrowserLayoutNodeV1* nodes;
  const ElectronNativeBrowserLayoutChildV1* children;
  const uint8_t* utf8;
  int32_t active_slot_index;  // -1 for an empty window.
  int32_t focused_node_index;  // -1 for empty; otherwise a leaf in active slot.
} ElectronNativeBrowserLayoutViewV1;

enum {
  ELECTRON_NATIVE_TAB_PINNED = 1 << 0,
  ELECTRON_NATIVE_TAB_ACTIVE = 1 << 1,
  ELECTRON_NATIVE_TAB_SELECTED = 1 << 2,
  ELECTRON_NATIVE_TAB_LOADING = 1 << 3,
  ELECTRON_NATIVE_TAB_AUDIBLE = 1 << 4,
  ELECTRON_NATIVE_TAB_MUTED = 1 << 5,
  ELECTRON_NATIVE_TAB_DISCARDED = 1 << 6,
  ELECTRON_NATIVE_TAB_FROZEN = 1 << 7,
  ELECTRON_NATIVE_TAB_NEEDS_ATTENTION = 1 << 8,
  ELECTRON_NATIVE_TAB_MATERIALIZED = 1 << 9
};
typedef struct ElectronNativeBrowserTabV1 {
  int32_t web_contents_id;
  uint32_t flags;
  ElectronNativeBrowserTokenV1 group;
  ElectronNativeBrowserTokenV1 split;
  ElectronNativeBrowserTextV1 title;
  ElectronNativeBrowserTextV1 url;
} ElectronNativeBrowserTabV1;
typedef struct ElectronNativeBrowserGroupV1 {
  ElectronNativeBrowserTokenV1 id;
  int32_t native_group_id;  // -1 when no legacy integer identity exists.
  uint32_t collapsed;
  uint32_t color;  // Stable catalog palette: grey/blue/red/yellow/green/pink/purple/cyan/orange = 0..8.
  uint32_t reserved;
  ElectronNativeBrowserTextV1 title;
} ElectronNativeBrowserGroupV1;
typedef struct ElectronNativeBrowserCatalogViewV1 {
  ElectronNativeBrowserStateV1 state;
  uint64_t presentation_revision;
  uint64_t tab_count;
  uint64_t group_count;
  uint64_t utf8_length;
  const ElectronNativeBrowserTabV1* tabs;  // Authoritative model order.
  const ElectronNativeBrowserGroupV1* groups;  // First-member order.
  const uint8_t* utf8;  // Length-delimited; embedded NUL is not a terminator.
} ElectronNativeBrowserCatalogViewV1;
typedef void (*ElectronNativeBrowserCatalogObserverV1)(
    void* context, ElectronNativeBrowserStatus status,
    const ElectronNativeBrowserStateV1* state, uint64_t presentation_revision);

enum {
  ELECTRON_NATIVE_NAV_LOADING = 1 << 0,
  ELECTRON_NATIVE_NAV_CAN_GO_BACK = 1 << 1,
  ELECTRON_NATIVE_NAV_CAN_GO_FORWARD = 1 << 2,
  ELECTRON_NATIVE_NAV_BACK_BUTTON_ENABLED = 1 << 3,
  ELECTRON_NATIVE_NAV_FORWARD_BUTTON_ENABLED = 1 << 4,
  ELECTRON_NATIVE_NAV_INITIAL = 1 << 5,
  ELECTRON_NATIVE_NAV_ENTRY_INITIAL = 1 << 0,
  ELECTRON_NATIVE_NAV_ENTRY_HAS_POST_DATA = 1 << 1,
  ELECTRON_NATIVE_NAV_ENTRY_ERROR = 1 << 2,
  ELECTRON_NATIVE_BROWSER_MAX_NAVIGATION_ENTRIES = 4096,
  ELECTRON_NATIVE_BROWSER_MAX_NAVIGATION_TEXT_BYTES = 16 * 1024 * 1024
};
typedef struct ElectronNativeBrowserNavigationEntryV1 {
  int32_t entry_id;  // Exact NavigationEntry identity; not a tab id or index.
  int32_t index;     // Original controller index, including an initial entry.
  uint32_t flags;
  uint32_t transition;  // Complete Chromium PageTransition bits, not a string.
  int32_t http_status_code;
  uint32_t reserved;
  ElectronNativeBrowserTextV1 title;
  ElectronNativeBrowserTextV1 url;
  ElectronNativeBrowserTextV1 virtual_url;
  ElectronNativeBrowserTextV1 original_url;
  ElectronNativeBrowserTextV1 favicon_url;
} ElectronNativeBrowserNavigationEntryV1;
typedef struct ElectronNativeBrowserNavigationViewV1 {
  ElectronNativeBrowserStateV1 state;
  uint64_t navigation_revision;
  uint64_t presentation_revision;  // Per-WebContents; includes title/loading.
  uint64_t window_presentation_revision;  // observe_catalog comparison domain.
  uint64_t entry_count;
  uint64_t utf8_length;
  int32_t web_contents_id;
  int32_t current_index;
  int32_t committed_index;
  int32_t pending_index;  // -1 also represents a new, not-in-history entry.
  int32_t pending_entry_id;  // -1 means no pending entry.
  uint32_t flags;
  ElectronNativeBrowserTokenV1 document;  // Exact primary document token.
  ElectronNativeBrowserTextV1 committed_url;
  ElectronNativeBrowserTextV1 visible_url;
  ElectronNativeBrowserTextV1 pending_url;
  const ElectronNativeBrowserNavigationEntryV1* entries;
  const uint8_t* utf8;
} ElectronNativeBrowserNavigationViewV1;

enum {
  ELECTRON_NATIVE_DECISION_REQUESTED = 1,
  ELECTRON_NATIVE_DECISION_COMPLETED = 2,
  ELECTRON_NATIVE_DECISION_BEFOREUNLOAD = 1,
  ELECTRON_NATIVE_DECISION_REPOST = 2,
  ELECTRON_NATIVE_DECISION_PWA = 3,
  ELECTRON_NATIVE_DECISION_CANCEL = 0,
  ELECTRON_NATIVE_DECISION_PROCEED = 1,
  // PWA only: the Swift application has actually opened the target elsewhere.
  // The bridge records the launch and cancels this navigation; it does not
  // claim that marking launch metadata creates an application window.
  ELECTRON_NATIVE_DECISION_OPENED_IN_APP = 2,
  ELECTRON_NATIVE_DECISION_IS_RELOAD = 1 << 0,
  ELECTRON_NATIVE_BROWSER_MAX_PENDING_DECISIONS = 16,
  ELECTRON_NATIVE_BROWSER_MAX_DECISION_TEXT_BYTES = 2 * 1024 * 1024
};
typedef struct ElectronNativeBrowserDecisionEventV1 {
  uint64_t request_id;  // Native allocated, never reused within this handle.
  ElectronNativeBrowserStateV1 state;
  uint32_t event;
  uint32_t kind;
  ElectronNativeBrowserStatus status;
  uint32_t flags;
  int32_t web_contents_id;
  uint32_t reserved;
  ElectronNativeBrowserTokenV1 document;
  ElectronNativeBrowserTextV1 origin;
  ElectronNativeBrowserTextV1 url;
  ElectronNativeBrowserTextV1 app_id;
  ElectronNativeBrowserTextV1 manifest_id;
  ElectronNativeBrowserTextV1 name;
  ElectronNativeBrowserTextV1 scope;
  ElectronNativeBrowserTextV1 theme_color;
  ElectronNativeBrowserTextV1 background_color;
  uint64_t utf8_length;
  const uint8_t* utf8;  // Borrowed only during this UI-thread callback.
} ElectronNativeBrowserDecisionEventV1;
typedef void (*ElectronNativeBrowserDecisionObserverV1)(
    void* context, const ElectronNativeBrowserDecisionEventV1* event);

enum {
  ELECTRON_NATIVE_NAVIGATE_URL = 1,
  ELECTRON_NATIVE_NAVIGATE_BACK = 2,
  ELECTRON_NATIVE_NAVIGATE_FORWARD = 3,
  ELECTRON_NATIVE_NAVIGATE_HISTORY_ENTRY = 4,
  ELECTRON_NATIVE_NAVIGATE_RELOAD = 5,
  ELECTRON_NATIVE_NAVIGATE_STOP = 6,
  ELECTRON_NATIVE_NAVIGATE_BYPASS_CACHE = 1 << 0,
  ELECTRON_NATIVE_NAVIGATION_NOT_DISPATCHED = 0,
  ELECTRON_NATIVE_NAVIGATION_DISPATCHED = 1,
  ELECTRON_NATIVE_NAVIGATION_OPENED_IN_APP = 2,
  ELECTRON_NATIVE_NAVIGATION_NO_TARGET = 3,
  ELECTRON_NATIVE_BROWSER_MAX_NAVIGATION_HEADERS_BYTES = 64 * 1024,
  ELECTRON_NATIVE_BROWSER_MAX_PENDING_NAVIGATION_COMMANDS = 16
};
typedef struct ElectronNativeBrowserNavigateV1 {
  uint64_t command_id;
  uint64_t expected_model_revision;
  uint64_t expected_layout_revision;
  uint64_t expected_navigation_revision;
  ElectronNativeBrowserTokenV1 expected_document;
  int32_t web_contents_id;
  uint32_t action;
  int32_t history_entry_id;  // Stable native entry id, not a guessed index; -1 otherwise.
  uint32_t flags;
  const uint8_t* url;
  uint64_t url_length;
  const uint8_t* referrer;
  uint64_t referrer_length;
  const uint8_t* extra_headers;
  uint64_t extra_headers_length;
} ElectronNativeBrowserNavigateV1;

typedef struct ElectronNativeBrowserNavigationCommandResultV1 {
  ElectronNativeBrowserCommandResultV1 command;
  // DISPATCHED means the native controller was invoked, not that a page
  // committed or loaded successfully. Observe native navigation/page state
  // for that result; never use this receipt as visible-frame/performance proof.
  uint32_t disposition;
  uint32_t reserved;
  uint64_t navigation_revision;
} ElectronNativeBrowserNavigationCommandResultV1;
typedef void (*ElectronNativeBrowserNavigationCommandObserverV1)(
    void* context, uint64_t command_id,
    const ElectronNativeBrowserNavigationCommandResultV1* result);

// An existing-pane move. No caller-supplied layout is accepted.
// Zones: 0 swap, 1 left, 2 right, 3 top, 4 bottom (same slot);
// 5/6 extract before/after the target sidebar slot (CAP_PANE_SIDEBAR).
// Sidebar moves extract a split leaf or reorder an existing singleton slot;
// both preserve pin/group state and activate the dropped source. Zones 0...4
// preserve focus. Retained presentation accepts 1...16 panes.
typedef struct ElectronNativeBrowserMovePaneV1 {
  uint64_t command_id, expected_model_revision, expected_layout_revision;
  int32_t source_id, target_id;
  uint32_t zone, reserved;
} ElectronNativeBrowserMovePaneV1;

// Transient compositor-only presentation. Begin captures bounded surface
// references once; updates never resize a guest or mutate browser state.
// phase: 0 begin, 1 update, 2 cancel, 3 finish after matching live frames,
// 4 check that the hidden-host preparation frame has been presented.
// 5 finish a sidebar extraction after the remaining visible subset is ready.
// 6 prepare/cache semantic destination sizes (CAP_PANE_PREVIEWS), not motion
// frames. 7 suspend preparation and restore authoritative viewport sizes.
// These phases never change committed layout, selection, or viewport receipts.
// Phases 3, 4 and 5 return BUSY while waiting; phase 4 does not move surfaces.
// Cancel ignores revision fences, but always requires the owning session ID.
typedef struct ElectronNativeBrowserPaneFrameV1 {
  int32_t web_contents_id;
  double x, y, width, height;
  // Optional immutable CGImage title strip, copied only at begin (macOS).
  // Chrome and guest then share one compositor subtree/rounded clip.
  const void* title_image;
  double image_scale, header_height, corner_radius, border_width;
  uint32_t background_argb, border_argb, highlight_argb;
} ElectronNativeBrowserPaneFrameV1;
typedef struct ElectronNativeBrowserPaneDragV1 {
  uint64_t session_id, expected_model_revision, expected_layout_revision;
  uint32_t phase, count;
  const ElectronNativeBrowserPaneFrameV1* frames;
} ElectronNativeBrowserPaneDragV1;

// Retargetable insertion presentation. Unlike a drag, phase 0 may add pane IDs
// to the same owned session. Existing retained surfaces survive retargeting.
// Frames are viewport rectangles; title height extends them upward. Content
// dimensions are the final viewport size, never an intermediate animation size.
typedef struct ElectronNativeBrowserPaneTransitionFrameV1 {
  ElectronNativeBrowserPaneFrameV1 frame;
  double opacity;
  double content_width, content_height;
  // Optional immutable AppKit canvas, only accepted for loaded about:blank.
  // image_scale is shared with the title; the caller retains it during the call.
  const void* native_content_image;
  double trailing_actions_width;
} ElectronNativeBrowserPaneTransitionFrameV1;
typedef struct ElectronNativeBrowserPaneTransitionV1 {
  uint64_t session_id, expected_model_revision, expected_layout_revision;
  // 5 prepares matching live frames beneath retained cards without releasing
  // them. OK means the parent frame presented; the caller can commit native
  // chrome and call phase 3 in the same transaction. CAP_PANE_RESIZE_HANDOFF.
  uint32_t phase, count; // 0 begin/retarget, 1 sample, 2 cancel, 3 finish, 4 ready.
  const ElectronNativeBrowserPaneTransitionFrameV1* frames;
} ElectronNativeBrowserPaneTransitionV1;

// Paint-only observation; never advances model/layout revisions. Values are
// borrowed during this UI-thread callback. valid=0 clears an old document.
typedef struct ElectronNativeBrowserPaneColorV1 {
  int32_t web_contents_id;
  uint32_t argb;
  uint64_t generation, sequence;
  uint32_t valid, reserved;
} ElectronNativeBrowserPaneColorV1;
typedef void (*ElectronNativeBrowserPaneColorObserverV1)(
    void* context, const ElectronNativeBrowserPaneColorV1* color);
typedef struct ElectronNativeBrowserPaneColorStatsV1 {
  uint64_t requested, completed, published, readback_bytes;
} ElectronNativeBrowserPaneColorStatsV1;

typedef struct ElectronNativeBrowserAPIv1 {
  uint32_t struct_size;
  uint32_t abi_version;
  uint64_t capabilities;
  // macOS: content NSView returned by BrowserWindow.getNativeWindowHandle(),
  // NOT an NSWindow. Pointer identity is matched; input is never dereferenced.
  // This bootstrap does not require JS after the handle is acquired.
  ElectronNativeBrowserStatus (*open)(void* native_content_view,
                                      ElectronNativeBrowserHost** host);
  ElectronNativeBrowserStatus (*close)(ElectronNativeBrowserHost* host);
  ElectronNativeBrowserStatus (*read_state)(
      ElectronNativeBrowserHost* host, ElectronNativeBrowserStateV1* state);
  ElectronNativeBrowserStatus (*observe)(
      ElectronNativeBrowserHost* host,
      ElectronNativeBrowserObserverV1 observer, void* context);
  // The function return and result.status match. State is valid on OK or
  // STALE_REVISION; other failure states must not replace a live projection.
  ElectronNativeBrowserStatus (*activate)(
      ElectronNativeBrowserHost* host,
      const ElectronNativeBrowserActivateV1* command,
      ElectronNativeBrowserCommandResultV1* result);
  // Appended ABI extension; preceding fields/record sizes are unchanged.
  // Copy owns only immutable values, not live model/WebContents pointers.
  ElectronNativeBrowserStatus (*copy_catalog)(ElectronNativeBrowserHost* host,
                                             ElectronNativeBrowserCatalog** catalog);
  const ElectronNativeBrowserCatalogViewV1* (*catalog_view)(
      const ElectronNativeBrowserCatalog* catalog);
  void (*release_catalog)(ElectronNativeBrowserCatalog* catalog);
  // Replaces the compact observer (and vice versa). Signals model, holder
  // presentation, and layout invalidation; no full snapshot in an input ack.
  ElectronNativeBrowserStatus (*observe_catalog)(
      ElectronNativeBrowserHost* host,
      ElectronNativeBrowserCatalogObserverV1 observer, void* context);
  // Shares the host's command sequence/receipts with activate. URL is copied;
  // no borrowed pointer is retained. Profile/defaults belong to the native
  // window; this cannot change partition or enable privileged WebUI.
  ElectronNativeBrowserStatus (*create_tab)(
      ElectronNativeBrowserHost* host,
      const ElectronNativeBrowserCreateV1* command,
      ElectronNativeBrowserCreateResultV1* result);
  // PENDING accepts one operation and retains observer/context until its single
  // COMPLETED event. Other returns are synchronous receipts/rejections and do
  // not retain them. In-flight duplicate requests return BUSY. At most eight
  // closes may be pending per host. Other commands/observations remain usable.
  // close(host) returns BUSY until accepted close operations have completed.
  ElectronNativeBrowserStatus (*close_tab)(
      ElectronNativeBrowserHost* host,
      const ElectronNativeBrowserCloseV1* command,
      ElectronNativeBrowserCloseObserverV1 observer, void* context,
      ElectronNativeBrowserCommandResultV1* result);
  ElectronNativeBrowserStatus (*reply_close)(
      ElectronNativeBrowserHost* host, uint64_t command_id, uint32_t allow);
  // OK means cancellation was accepted, not that its deferred completion has
  // already been delivered. BUSY means the native close has passed its commit
  // boundary; await its real result rather than reporting cancellation.
  ElectronNativeBrowserStatus (*cancel_close)(
      ElectronNativeBrowserHost* host, uint64_t command_id);
  // Idempotent window-lifetime lease. BUSY if another native client owns it or
  // the legacy viewport set is nonempty. The migration adapter must retire
  // explicitly; this never steals or silently clears someone else's geometry.
  // close(host) releases only that host's lease and detaches its viewports.
  ElectronNativeBrowserStatus (*acquire_viewports)(
      ElectronNativeBrowserHost* host, ElectronNativeBrowserViewportStateV1* state);
  ElectronNativeBrowserStatus (*read_viewport_state)(
      ElectronNativeBrowserHost* host, ElectronNativeBrowserViewportStateV1* state);
  ElectronNativeBrowserStatus (*read_viewport)(
      ElectronNativeBrowserHost* host, int32_t web_contents_id,
      ElectronNativeBrowserViewportV1* viewport);
  // Presentation uses the same receipt sequence as browser commands, with
  // owned arguments and all three fences. No guest-view manipulation in Swift.
  ElectronNativeBrowserStatus (*present_viewports)(
      ElectronNativeBrowserHost* host, const ElectronNativeBrowserPresentV1* command,
      ElectronNativeBrowserViewportResultV1* result);
  // Restore page focus only; use activate first to change the selected pane.
  // Neither this function nor presentation activates the application/window.
  ElectronNativeBrowserStatus (*focus_viewport)(
      ElectronNativeBrowserHost* host, const ElectronNativeBrowserFocusV1* command,
      ElectronNativeBrowserViewportResultV1* result);
  // Read-only, exact native controller state. Does not thaw/materialize a tab,
  // navigate, or consume a command id. Installs a native-only WebContents
  // observation so subsequent navigation/history/metadata changes invalidate
  // observe_catalog without depending on a renderer client. Bounds fail
  // explicitly with LIMIT_EXCEEDED, never publish truncated history.
  ElectronNativeBrowserStatus (*copy_navigation)(
      ElectronNativeBrowserHost* host, int32_t web_contents_id,
      ElectronNativeBrowserNavigation** navigation);
  // Immutable value ownership; view/release may run on any thread.
  const ElectronNativeBrowserNavigationViewV1* (*navigation_view)(
      const ElectronNativeBrowserNavigation* navigation);
  void (*release_navigation)(ElectronNativeBrowserNavigation* navigation);
  // Relinquish this guest's renderer, native first-responder and active-guest
  // keyboard ownership before Swift chrome takes input. Does not hide, detach,
  // navigate, change selection, or activate a window/application. All three
  // fences and the shared command receipt sequence apply. A replay does not
  // blur again after some later command or user interaction restored focus.
  ElectronNativeBrowserStatus (*blur_viewport)(
      ElectronNativeBrowserHost* host, const ElectronNativeBrowserBlurV1* command,
      ElectronNativeBrowserViewportResultV1* result);
  // Exclusive, explicit native ownership for navigation decisions. Existing
  // legacy prompts must drain before takeover. Native ownership never defaults
  // beforeunload to acceptance or falls back to a renderer handler. UI delivery
  // is deferred and bounded; document/navigation/holder loss cancels the request.
  ElectronNativeBrowserStatus (*acquire_navigation_decisions)(
      ElectronNativeBrowserHost* host, ElectronNativeBrowserDecisionObserverV1 observer,
      void* context);
  // Matching repeated replies replay a bounded receipt without applying twice;
  // conflicting or expired replies fail. This is not the browser command-id
  // sequence. PENDING means a nested engine command deferred this exact answer;
  // the owner revalidates/applies it when that command finishes and emits a
  // completion. PWA OPENED_IN_APP is legal only after successful native app launch.
  ElectronNativeBrowserStatus (*reply_navigation_decision)(
      ElectronNativeBrowserHost* host, uint64_t request_id, uint32_t answer);
  // Cancels pending native decisions and suppresses all future callbacks before
  // returning. close(host) performs the same release. Never use as implicit
  // permission to resume a renderer shell; migration handoff is explicit.
  ElectronNativeBrowserStatus (*release_navigation_decisions)(
      ElectronNativeBrowserHost* host);
  // Requires this host's explicit native decision lease. Validated arguments
  // and the command id share the existing bounded receipt sequence. Accepted
  // commands return PENDING and borrow context until exactly one deferred
  // dispatch result. A completed replay is synchronous and installs no observer;
  // repeating an outstanding command returns BUSY, never a second callback.
  ElectronNativeBrowserStatus (*navigate)(
      ElectronNativeBrowserHost* host, const ElectronNativeBrowserNavigateV1* command,
      ElectronNativeBrowserNavigationCommandObserverV1 observer, void* context,
      ElectronNativeBrowserNavigationCommandResultV1* result);
  // Cancels a still-reversible policy wait. BUSY after controller dispatch:
  // await its receipt; use an explicit, freshly fenced STOP to stop page loading.
  // This cancellation must never stop a newer navigation on the same tab.
  ElectronNativeBrowserStatus (*cancel_navigation)(
      ElectronNativeBrowserHost* host, uint64_t command_id);
  // Read-only normalized fork layout. No storing, revision increment, renderer
  // materialization or JS/JSON topology bridge. Bounds fail without truncation.
  ElectronNativeBrowserStatus (*copy_layout)(
      ElectronNativeBrowserHost* host, ElectronNativeBrowserLayout** layout);
  const ElectronNativeBrowserLayoutViewV1* (*layout_view)(
      const ElectronNativeBrowserLayout* layout);
  void (*release_layout)(ElectronNativeBrowserLayout* layout);
  ElectronNativeBrowserStatus (*reorder_tabs)(
      ElectronNativeBrowserHost* host, const ElectronNativeBrowserReorderV1* command,
      ElectronNativeBrowserCommandResultV1* result);
  ElectronNativeBrowserStatus (*set_pinned)(
      ElectronNativeBrowserHost* host, const ElectronNativeBrowserPinV1* command,
      ElectronNativeBrowserCommandResultV1* result);
  ElectronNativeBrowserStatus (*move_to_group)(
      ElectronNativeBrowserHost* host, const ElectronNativeBrowserGroupMoveV1* command,
      ElectronNativeBrowserCommandResultV1* result);
  // Optional capability-gated append. Does not create groups or mutate product
  // metadata, membership, selection, pinning or split layout.
  ElectronNativeBrowserStatus (*update_group)(
      ElectronNativeBrowserHost* host, const ElectronNativeBrowserGroupPropertiesV1* command,
      ElectronNativeBrowserCommandResultV1* result);
  ElectronNativeBrowserStatus (*create_group)(
      ElectronNativeBrowserHost* host, const ElectronNativeBrowserGroupCreateV1* command,
      ElectronNativeBrowserGroupCreateResultV1* result);
  // Optional append, sharing create_tab's receipt/partial-identity contract.
  // Replay identity includes the original anchor, never its resolved index.
  ElectronNativeBrowserStatus (*create_tab_after)(
      ElectronNativeBrowserHost* host, const ElectronNativeBrowserCreateAfterV1* command,
      ElectronNativeBrowserCreateResultV1* result);
  // Same exactly-once and committed-ID-on-readback-failure contract as create.
  ElectronNativeBrowserStatus (*duplicate_tab)(
      ElectronNativeBrowserHost* host, const ElectronNativeBrowserDuplicateV1* command,
      ElectronNativeBrowserCreateResultV1* result);
  // prepare/release/view functions below are thread-safe value operations. The
  // host restore is synchronous on the browser UI thread and not reversible
  // after entry. Callers may cancel preparation, never discard a committed
  // receipt or automatically retry a partial restore with a new command id.
  ElectronNativeBrowserStatus (*prepare_restore)(
      const uint8_t* session_json, uint64_t length, ElectronNativeBrowserRestorePlan** plan);
  void (*release_restore_plan)(ElectronNativeBrowserRestorePlan* plan);
  ElectronNativeBrowserStatus (*restore_window)(
      ElectronNativeBrowserHost* host, const ElectronNativeBrowserRestoreV1* command,
      ElectronNativeBrowserRestoreResult** result);
  const ElectronNativeBrowserRestoreResultViewV1* (*restore_result_view)(
      const ElectronNativeBrowserRestoreResult* result);
  void (*release_restore_result)(ElectronNativeBrowserRestoreResult* result);
  // UI-thread capture without IO, navigation, materialization or mutation.
  // The immutable value view/encoding/release can run off-main on any thread.
  ElectronNativeBrowserStatus (*copy_session)(
      ElectronNativeBrowserHost* host, ElectronNativeBrowserSession** session);
  const ElectronNativeBrowserSessionViewV1* (*session_view)(
      const ElectronNativeBrowserSession* session);
  void (*release_session)(ElectronNativeBrowserSession* session);
  // Geometry, visibility and corner clipping commit together under the same
  // lease/fences/receipt sequence as V1. No host-side guest layer access.
  ElectronNativeBrowserStatus (*read_viewport_v2)(
      ElectronNativeBrowserHost* host, int32_t web_contents_id,
      ElectronNativeBrowserViewportV2* viewport);
  ElectronNativeBrowserStatus (*present_viewports_v2)(
      ElectronNativeBrowserHost* host, const ElectronNativeBrowserPresentV2* command,
      ElectronNativeBrowserViewportResultV1* result);
  ElectronNativeBrowserStatus (*move_pane)(
      ElectronNativeBrowserHost*, const ElectronNativeBrowserMovePaneV1*,
      ElectronNativeBrowserCommandResultV1*);
  ElectronNativeBrowserStatus (*present_pane_drag)(
      ElectronNativeBrowserHost*, const ElectronNativeBrowserPaneDragV1*);
  // Exact visible-page subscription, independent of the catalog observer.
  // count=0 stops work; NULL callback releases and cancels all queued delivery.
  // No page is materialized, shown, activated or kept awake by this API.
  ElectronNativeBrowserStatus (*observe_pane_colors)(
      ElectronNativeBrowserHost*, const int32_t* web_contents_ids, uint32_t count,
      ElectronNativeBrowserPaneColorObserverV1, void* context);
  ElectronNativeBrowserStatus (*read_pane_color_stats)(
      ElectronNativeBrowserHost*, ElectronNativeBrowserPaneColorStatsV1*);
  ElectronNativeBrowserStatus (*present_pane_transition)(
      ElectronNativeBrowserHost*, const ElectronNativeBrowserPaneTransitionV1*);
} ElectronNativeBrowserAPIv1;

typedef const ElectronNativeBrowserAPIv1* (*ElectronNativeBrowserGetAPIFn)(
    uint32_t abi_version, uint32_t minimum_struct_size);

// Resolve this one public symbol, never private mangled implementation symbols.
// NULL means unsupported version/size; there is no implicit renderer fallback.
__attribute__((visibility("default"))) const ElectronNativeBrowserAPIv1*
ElectronNativeBrowserBridgeGetAPI(uint32_t abi_version,
                                uint32_t minimum_struct_size);

#ifdef __cplusplus
}  // extern "C"
#endif

#endif  // ELECTRON_SHELL_BROWSER_NATIVE_BROWSER_BRIDGE_NATIVE_BROWSER_BRIDGE_H_
