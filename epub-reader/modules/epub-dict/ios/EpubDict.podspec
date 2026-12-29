require 'json'
package = JSON.parse(File.read(File.join(__dir__, '..', '..', '..', 'package.json')))
Pod::Spec.new do |s|
  s.name = 'EpubDict'
  s.version = package['version']
  s.summary = 'On-device dictionary lookup for EPUB Reader'
  s.license = 'MIT'
  s.author = 'morita'
  s.homepage = 'https://example.invalid/epub-reader'
  s.platforms = { :ios => '15.1' }
  s.swift_version = '5.4'
  s.source = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.{h,m,swift}'
end
