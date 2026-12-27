const { withXcodeProject, withDangerousMod } = require('@expo/config-plugins');
const fs = require('fs');
const path = require('path');

const TARGET = 'BroadcastExtension';
const BUNDLE_ID = 'jp.allsunday1122.screenrec.broadcast';
const FILES = ['SampleHandler.swift', 'Info.plist', 'BroadcastExtension.entitlements', 'PrivacyInfo.xcprivacy'];
const ICONS = {
  'AppIcon60x60@2x.png': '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',
  'AppIcon60x60@3x.png': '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',
};

function withExtensionFiles(config) {
  return withDangerousMod(config, [
    'ios',
    async (cfg) => {
      const src = path.join(cfg.modRequest.projectRoot, 'broadcast-extension');
      const dest = path.join(cfg.modRequest.platformProjectRoot, TARGET);
      fs.mkdirSync(dest, { recursive: true });
      for (const f of FILES) fs.copyFileSync(path.join(src, f), path.join(dest, f));
      // App extensions without an icon (CFBundleIconName) are invalidated
      // by App Store Connect silently (build never appears in TestFlight).
      for (const [name, b64] of Object.entries(ICONS)) {
        fs.writeFileSync(path.join(dest, name), Buffer.from(b64, 'base64'));
      }
      return cfg;
    },
  ]);
}

function withExtensionTarget(config) {
  return withXcodeProject(config, (cfg) => {
    const proj = cfg.modResults;
    if (proj.pbxTargetByName(TARGET)) return cfg;

    const target = proj.addTarget(TARGET, 'app_extension', TARGET, BUNDLE_ID);

    // Group path is TARGET, so file references must be bare filenames;
    // prefixing them with TARGET/ doubles the path (BroadcastExtension/BroadcastExtension/...).
    const group = proj.addPbxGroup([...FILES, ...Object.keys(ICONS)], TARGET, TARGET);
    const mainGroupId = proj.getFirstProject().firstProject.mainGroup;
    proj.addToPbxGroup(group.uuid, mainGroupId);

    proj.addBuildPhase(
      ['SampleHandler.swift'],
      'PBXSourcesBuildPhase',
      'Sources',
      target.uuid
    );
    // addPbxGroup puts every file into Resources already; adding the icons
    // again would duplicate them. Info.plist/entitlements/SampleHandler.swift
    // must not be copied as resources (duplicate Info.plist in the appex).
    const resourcesPhase = proj.pbxResourcesBuildPhaseObj(target.uuid);
    if (resourcesPhase) {
      const buildFiles = proj.pbxBuildFileSection();
      resourcesPhase.files = resourcesPhase.files.filter((entry) => {
        const bf = buildFiles[entry.value];
        const ref = bf && proj.pbxFileReferenceSection()[bf.fileRef];
        return !ref || !/(Info\.plist|\.entitlements|SampleHandler\.swift)$/.test(ref.path || '');
      });
    }
    proj.addBuildPhase([], 'PBXFrameworksBuildPhase', 'Frameworks', target.uuid);

    for (const fw of ['ReplayKit.framework', 'AVFoundation.framework', 'CoreMedia.framework']) {
      proj.addFramework(fw, { target: target.uuid });
    }

    // Apply settings to this target's own configurations, resolved via its
    // buildConfigurationList. Matching PRODUCT_NAME text silently matched
    // nothing: the appex Info.plist in Builds 1-3 was a 208-byte
    // Xcode-generated minimal plist without NSExtension, so App Store
    // Connect invalidated every upload and no build ever appeared.
    const nativeTarget = proj.pbxNativeTargetSection()[target.uuid];
    const configList =
      proj.pbxXCConfigurationList()[nativeTarget.buildConfigurationList];
    const configs = proj.pbxXCBuildConfigurationSection();
    let applied = 0;
    for (const ref of configList.buildConfigurations) {
      const entry = configs[ref.value];
      if (!entry || !entry.buildSettings) continue;
      applied += 1;
      Object.assign(entry.buildSettings, {
        INFOPLIST_FILE: `"${TARGET}/Info.plist"`,
        CODE_SIGN_ENTITLEMENTS: `"${TARGET}/BroadcastExtension.entitlements"`,
        SWIFT_VERSION: '5.0',
        IPHONEOS_DEPLOYMENT_TARGET: '15.1',
        TARGETED_DEVICE_FAMILY: '"1"',
        // Extension version/build must match the host app, otherwise
        // App Store Connect invalidates the binary. Derive from app.json
        // (single source) instead of hardcoding.
        MARKETING_VERSION: cfg.version || '0.1.0',
        CURRENT_PROJECT_VERSION: String((cfg.ios && cfg.ios.buildNumber) || '1'),
        GENERATE_INFOPLIST_FILE: 'NO',
        PRODUCT_MODULE_NAME: TARGET,
        DEFINES_MODULE: 'YES',
        SKIP_INSTALL: 'YES',
      });
    }
    if (applied === 0) {
      throw new Error('BroadcastExtension build settings were not applied');
    }
    return cfg;
  });
}

module.exports = (config) => withExtensionTarget(withExtensionFiles(config));
