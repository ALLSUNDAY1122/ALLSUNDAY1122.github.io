require 'json'
# Same shape as modules/epub-dict/ios/EpubDict.podspec. The version is
# read from epub-reader/package.json (modules/epub-poc/ios -> ../../..).
# The fallback only keeps `pod spec lint` from crashing in staging.
package_path = File.join(__dir__, '..', '..', '..', 'package.json')
package = File.exist?(package_path) ? JSON.parse(File.read(package_path)) : { 'version' => '0.1.0' }
Pod::Spec.new do |s|
  s.name = 'EpubPoc'
  s.version = package['version']
  s.summary = 'PoC WKWebView with epubpoc:// custom scheme handler for EPUB Reader'
  s.license = 'MIT'
  s.author = 'morita'
  s.homepage = 'https://example.invalid/epub-reader'
  s.platforms = { :ios => '15.5' }
  s.swift_version = '5.4'
  s.source = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks = 'WebKit'
  s.source_files = '**/*.{h,m,swift}'
end
