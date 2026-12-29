// PoC-only app entry. The simulator workflow copies this over App.js
// inside the CI workspace only; the production App.js in the repo is
// not modified (old route stays in parallel).
import React from 'react'
import { View } from 'react-native'
import EpubPocView from '../modules/epub-poc'

export default function PocApp() {
    return (
        <View style={{ flex: 1 }}>
            <EpubPocView
                bookPath="vertical.epub"
                harnessPath="poc/harness.html"
                style={{ flex: 1 }}
                onPocEvent={() => {}}
            />
        </View>
    )
}
