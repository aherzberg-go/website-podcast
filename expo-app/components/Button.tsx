// The one button. Every pill action in the app — job card, error card, cost
// sheet, the Start button — is this component; the callers pick a variant and
// a size instead of restyling a Pressable each time.
//
// Two contracts the tests query and this file must keep:
// - accessibilityLabel is always the visible label (ErrorCard's tests find
//   buttons by it), and testID passes through (JobCard's 'job-listen' etc.).
// - The Pressable's style stays a plain object, because the tests read
//   `props.style.backgroundColor` to check a button was promoted to primary.

import { Pressable, Text } from 'react-native';
import { color, font, hit, opacity, radius } from '../theme';

export default function Button({ label, onPress, variant = 'primary', size = 'card', disabled = false, testID }: {
  label: string;
  onPress: () => void;
  variant?: 'primary' | 'secondary' | 'ghost';
  /** card = minHeight 48 / font 15 (in-card actions);
   *  screen = hit.primary 52 / font 16 (screen-level actions). */
  size?: 'card' | 'screen';
  disabled?: boolean;
  testID?: string;
}) {
  return (
    <Pressable
      testID={testID}
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={disabled}
      onPress={onPress}
      style={{
        minHeight: size === 'screen' ? hit.primary : 48,
        borderRadius: radius.pill,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: variant === 'primary' ? color.accent : 'transparent',
        borderWidth: variant === 'secondary' ? 1 : 0,
        borderColor: variant === 'secondary' ? color.divider : 'transparent',
        opacity: disabled ? opacity.disabled : 1,
      }}
    >
      <Text style={{
        fontFamily: font.heading,
        fontSize: size === 'screen' ? 16 : 15,
        color: variant === 'primary' ? color.bg
          : variant === 'ghost' ? color.accent700
          : color.text,
      }}>
        {label}
      </Text>
    </Pressable>
  );
}
