{
  "targets": [
    {
      "target_name": "macos_settings_bridge",
      "sources": [ "src/macos_settings_bridge.mm" ],
      "actions": [{
        "action_name": "build_existing_radius_nux_preview",
        "inputs": [
          "import-prototype/build-nux-preview.sh",
          "import-prototype/prepare-resources.py",
          "import-prototype/prepare-nux-picker.py",
          "import-prototype/build-nux-terminal.mjs",
          "import-prototype/build-nux-chat.mjs",
          "<!@(find ../../src/renderer/features/chat/preview -type f \\( -name '*.tsx' -o -name '*.css' \\) | sort)",
          "<!@(find ../../../packages/chat-ui/src ../../../packages/ui/src -type f \\( -name '*.tsx' -o -name '*.ts' -o -name '*.css' \\) | sort)",
          "../../src/renderer/shared/styles/browser-shell.css",
          "../../build/radius-vite-aliases.ts",
          "<!@(find ../../../packages/brand/src/css ../../../packages/chat-core/src -type f \\( -name '*.ts' -o -name '*.css' \\) | sort)",
          "../../src/renderer/features/terminal/passive-nux-terminal.ts",
          "../../src/renderer/features/terminal/terminal-presentation.ts",
          "../../src/renderer/features/terminal/terminal-engine.ts",
          "../../src/renderer/features/terminal/terminal-constants.ts",
          "../../src/renderer/features/navigation/services/renderer-omnibox-default-actions.ts",
          "../../src/shared/navigation/omnibox/default-actions.ts",
          "../../src/shared/shortcuts/contracts.ts",
          "../../tsconfig.web.json",
          "../../assets/settings/nux/project-folder-picker-light.png",
          "../../assets/settings/nux/project-folder-picker-dark.png",
          "../../assets/settings/browser-import/chrome-logo.png",
          "../../assets/settings/browser-import/safari-logo.png",
          "../../assets/settings/browser-import/arc-logo.png",
          "../../../packages/brand/src/assets/logos/logomark-solid.png",
          "../../src/renderer/features/tabs/lib/chat-page-favicon.ts",
          "<!@(find ../../../packages/ghostty-terminal -path '*/node_modules' -prune -o -type f \\( -name '*.ts' -o -name '*.wasm' -o -name '*.json' \\) -print | sort)",
          "import-prototype/RadiusNuxPrototypeBridge.swift",
          "import-prototype/RadiusNuxTutorialGlassView.swift",
          "import-prototype/RadiusNuxKeychainPrompt.swift",
          "import-prototype/RadiusSidebarImportPreview.swift",
          "import-prototype/ImportModel.swift",
          "import-prototype/SettingsStyle.swift",
          "src/ui/settings_controls.inc.mm",
          "src/ui/settings_design_system.inc.mm",
          "src/common/drawing.inc.mm",
          "<!@(find ../macos-native-browser-shell/src/swift/Sources/RadiusNativeTabs -type f -name '*.swift' | sort)"
        ],
        "outputs": [
          "<(PRODUCT_DIR)/libradius-nux-preview.dylib",
          "<(PRODUCT_DIR)/RadiusNuxPreviewResources.bundle/Contents/Info.plist",
          "<(PRODUCT_DIR)/RadiusNuxPreviewResources.bundle/Contents/Resources/TerminalPreview.html",
          "<(PRODUCT_DIR)/RadiusNuxPreviewResources.bundle/Contents/Resources/ChatPreview.html",
          "<(PRODUCT_DIR)/RadiusNuxPreviewResources.bundle/Contents/Resources/ChatFavicon-light.txt",
          "<(PRODUCT_DIR)/RadiusNuxPreviewResources.bundle/Contents/Resources/ChatFavicon-dark.txt",
          "<(PRODUCT_DIR)/RadiusNuxPreviewResources.bundle/Contents/Resources/AuthLogomark.png"
        ],
        "action": ["bash", "import-prototype/build-nux-preview.sh", "<(PRODUCT_DIR)", "<(target_arch)"]
      }],
      "xcode_settings": {
        # Name the SDK. Left empty, gyp asks `xcrun --sdk ""`, which can pick
        # the Command Line Tools SDK even when Xcode is selected. That SDK has
        # no SwiftUI macro plugin, so the preview's @State fails to compile.
        "SDKROOT": "macosx",
        "CLANG_ENABLE_OBJC_ARC": "YES",
        "CLANG_CXX_LANGUAGE_STANDARD": "c++20",
        "MACOSX_DEPLOYMENT_TARGET": "13.0",
        "OTHER_CPLUSPLUSFLAGS": [ "-std=c++20" ],
        "OTHER_LDFLAGS": [
          "-framework", "AppKit",
          "-framework", "CoreImage",
          "-framework", "QuartzCore",
          "-framework", "Metal",
          "-framework", "MetalKit",
          "-framework", "Security",
          "-framework", "SecurityInterface",
          "-framework", "UniformTypeIdentifiers"
        ]
      }
    }
  ]
}
