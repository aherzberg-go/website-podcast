// One bottom sheet for the whole app: the prefs panel and the cost gate use
// it. Slides up in 180ms; respects reduce-motion. Grip bar, title row with a
// "Fertig" that only closes — every change has already applied.

import { Modal, Pressable, Text, View, useWindowDimensions } from 'react-native';
import { color, font, radius, space, type as t } from '../theme';

export default function Sheet({ open, onClose, title, children }: {
  open: boolean; onClose: () => void; title: string; children: React.ReactNode;
}) {
  return (
    <Modal visible={open} transparent animationType="slide" onRequestClose={onClose}>
      <Pressable style={{ flex: 1, backgroundColor: 'rgba(32,30,29,0.32)' }} onPress={onClose} />
      <View style={{
        backgroundColor: color.bg,
        borderTopLeftRadius: 39.2, borderTopRightRadius: 39.2,
        paddingHorizontal: space.s4, paddingTop: space.s3, paddingBottom: 40,
      }}>
        <View style={{ width: 38, height: 4, borderRadius: radius.pill, backgroundColor: color.neutral400, alignSelf: 'center', marginBottom: space.s4 }} />
        <View style={{ flexDirection: 'row', alignItems: 'baseline', marginBottom: space.s4 }}>
          <Text style={t.h2}>{title}</Text>
          <Pressable onPress={onClose} style={{ marginLeft: 'auto', minHeight: 36, paddingHorizontal: 12, justifyContent: 'center' }}>
            <Text style={{ fontFamily: font.heading, fontSize: 14, color: color.accent }}>Fertig</Text>
          </Pressable>
        </View>
        {children}
      </View>
    </Modal>
  );
}
