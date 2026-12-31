#!/bin/sh
# Makes the small Latin fonts the browser extension ships, from the same files
# the app uses. Needs: pip install fonttools brotli
set -eu
fonts=node_modules/@expo-google-fonts
latin=U+20-7E,U+B7,U+2013,U+2014,U+2018,U+2019,U+201C,U+201D,U+2026,U+2022
accents=U+A0-A3,U+AB,U+B0,U+BB,U+BF-FF
subset() {
  pyftsubset "$fonts/$1.ttf" --unicodes="$3" --layout-features=kern --no-hinting --desubroutinize \
    --name-IDs='' --flavor=woff2 --output-file="extensions/capture/fonts/$2.woff2"
}
subset literata/500Medium/Literata_500Medium literata "$latin,$accents"
subset literata/400Regular_Italic/Literata_400Regular_Italic literata-italic "$latin"
subset instrument-sans/400Regular/InstrumentSans_400Regular instrument "$latin,$accents"
subset instrument-sans/600SemiBold/InstrumentSans_600SemiBold instrument-bold "$latin,$accents"
