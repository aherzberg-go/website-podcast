// Lucide, as the design system asks. stroke-width 2.2 in the app (the system
// says 2.75 for chevrons at small sizes).
//   npx expo install lucide-react-native react-native-svg
import { Library, Link2, SlidersHorizontal, Play, Pause, Trash2, ChevronRight } from 'lucide-react-native';

const MAP = { library: Library, link: Link2, sliders: SlidersHorizontal, play: Play, pause: Pause, trash: Trash2, chevron: ChevronRight };

export function Icon({ name, color, size = 23 }: { name: keyof typeof MAP; color?: string; size?: number }) {
  const C = MAP[name];
  return <C color={color} size={size} strokeWidth={2.2} />;
}
