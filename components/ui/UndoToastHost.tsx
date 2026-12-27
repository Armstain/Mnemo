import React, { useEffect } from 'react';
import { useMnemoStore } from '@/hooks/use-mnemo-store';
import { Pressable } from 'react-native';
import { Text } from '@/components/ui/Text';
import { AnimatePresence, MotiView } from 'moti';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { haptic } from '@/lib/haptics';

import { useUndoToast } from '@/hooks/use-undo-toast';
import { useThemeColors } from '@/hooks/use-theme';
import { useReduceMotion } from '@/hooks/use-accessibility-motion';
import { EXIT_QUICK, SPRING_SHEET, motion } from '@/utils/motion';
import { CENTER_BUTTON_RISE, NAV_BAR_HEIGHT, navBottom } from '@/components/ui/nav-layout';

/**
 * Mounted once at the app root. Floats just above the tab bar so it never
 * competes with it — same reason the tab bar itself floats free of the
 * bottom edge instead of touching it.
 */
export function UndoToastHost() {
  const { toast, dismiss, showToast } = useUndoToast();
  const { pendingDelete, undoDelete, isLoaded } = useMnemoStore();
  useEffect(() => {
    if (!isLoaded || !pendingDelete) return;
    const durationMs = pendingDelete.expires - Date.now();
    if (durationMs <= 0) return;
    const undo = async () => {
      try {
        if (!await undoDelete(pendingDelete.token)) showToast({ message: 'Undo has expired' });
      } catch {
        const remaining = pendingDelete.expires - Date.now();
        showToast(remaining > 0
          ? { message: 'Couldn’t restore', actionLabel: 'Retry', onAction: undo, durationMs: remaining }
          : { message: 'Couldn’t restore before Undo expired' });
      }
    };
    showToast({ message: pendingDelete.whole ? 'Thread deleted' : 'Entry deleted', durationMs, onAction: undo });
  }, [pendingDelete, undoDelete, isLoaded, showToast]);
  const insets = useSafeAreaInsets();
  const colors = useThemeColors();
  const reduceMotion = useReduceMotion();

  return (
    <AnimatePresence>
      {toast && (
        <MotiView
          key={toast.id}
          from={{ opacity: 0, translateY: 16 }}
          animate={{ opacity: 1, translateY: 0 }}
          exit={{ opacity: 0, translateY: 16 }}
          transition={motion(SPRING_SHEET, reduceMotion)}
          exitTransition={motion(EXIT_QUICK, reduceMotion)}
          pointerEvents="box-none"
          className="absolute left-6 right-6 z-50 flex-row items-center justify-between rounded-md px-4 py-3.5"
          style={{
            bottom: navBottom(insets.bottom) + NAV_BAR_HEIGHT + CENTER_BUTTON_RISE + 12,
            backgroundColor: colors.surfaceHigh,
            borderWidth: 1,
            borderColor: colors.border,
            shadowColor: '#000000',
            shadowOffset: { width: 0, height: 6 },
            shadowRadius: 16,
            shadowOpacity: 0.18,
            elevation: 12,
          }}
        >
          <Text
            className="font-sans-medium text-sm text-fg flex-1 mr-3"
            numberOfLines={1}
          >
            {toast.message}
          </Text>
          {toast.onAction ? (
          <Pressable
            onPress={() => {
              haptic.tap();
              toast.onAction?.();
              dismiss();
            }}
            hitSlop={8}
            accessibilityRole="button"
            accessibilityLabel={toast.actionLabel}
          >
            <Text className="font-sans-semi text-sm" style={{ color: colors.accent }}>
              {toast.actionLabel}
            </Text>
          </Pressable>
          ) : null}
        </MotiView>
      )}
    </AnimatePresence>
  );
}
