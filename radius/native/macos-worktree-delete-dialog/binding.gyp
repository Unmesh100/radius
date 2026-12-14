{
  "targets": [
    {
      "target_name": "worktree_delete_dialog_bridge",
      "sources": [ "src/worktree_delete_dialog_bridge.mm", "src/selection_translation_popover.mm" ],
      "xcode_settings": {
        "CLANG_ENABLE_OBJC_ARC": "YES",
        "CLANG_CXX_LANGUAGE_STANDARD": "c++20",
        "MACOSX_DEPLOYMENT_TARGET": "13.0",
        "OTHER_CPLUSPLUSFLAGS": [ "-std=c++20" ],
        "OTHER_LDFLAGS": [
          "-framework", "AppKit",
          "-framework", "QuartzCore"
        ]
      }
    }
  ]
}
