require 'json'
package = JSON.parse(File.read(File.join(__dir__, '..', 'package.json')))
Pod::Spec.new do |s|
  s.name = 'KindleOcr'
  s.version = package['version']
  s.summary = 'On-device OCR using iOS Vision'
  s.license = 'MIT'
  s.author = 'ALLSUNDAY1122'
  s.homepage = 'https://github.com/ALLSUNDAY1122'
  s.platforms = { :ios => '15.1' }
  s.source = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.swift_version = '5.9'
  s.source_files = '**/*.{swift,h,m,mm}'
end
