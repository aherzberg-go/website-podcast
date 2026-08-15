import { Image } from 'react-native';

// One cover for every episode — the app icon, bundled. A remote/artwork-less
// lock screen was the alternative; a bundled URI avoids both the network and
// the expo-audio remote-artwork crash (expo#44496).
export const coverSource = require('../assets/images/cover.png');

export function coverUrl(): string | undefined {
  return Image.resolveAssetSource(coverSource)?.uri ?? undefined;
}
