import { View, Pressable } from 'react-native';
import { Surface } from '@/components/ui/Card';
import { TextInput } from '@/components/ui/TextInput';
import { Text } from '@/components/ui/Text';
import { Key, Eye, EyeOff, AlertCircle } from 'lucide-react-native';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useState } from 'react';
import { Button, IconButton } from '@/components/ui/Button';
import { Pill } from '@/components/ui/Pill';
import { noFocusRing } from '@/utils/web';
import { Icon } from '@/components/ui/Icon';
import { useThemeColors } from '@/hooks/use-theme';
import {
  getActiveApiKey,
  saveApiKey,
  validateApiKey,
  loadStoredApiKeys,
} from '@/lib/api-key';

const CONSOLE_URL = 'https://aistudio.google.com/app/apikey';

export function ApiKeyConfigCard() {
  const colors = useThemeColors();
  const [inputKey, setInputKey] = useState('');
  const [showKey, setShowKey] = useState(false);
  const [source, setSource] = useState<'custom' | 'none'>('none');
  const [isTesting, setIsTesting] = useState(false);
  const [isSaving, setIsSaving] = useState(false);
  const [testResult, setTestResult] = useState<{ success: boolean; message: string } | null>(null);

  useEffect(() => {
    (async () => {
      await loadStoredApiKeys();
      setInputKey(getActiveApiKey());
      setSource(getActiveApiKey() ? 'custom' : 'none');
    })();
  }, []);

  const handleSave = async () => {
    setIsSaving(true);
    setTestResult(null);
    try {
      await saveApiKey(inputKey);
      const newSource = getActiveApiKey() ? 'custom' : 'none';
      setSource(newSource);
      if (inputKey.trim()) {
        setTestResult({ success: true, message: 'Key saved securely!' });
      } else {
        setTestResult({ success: true, message: 'Custom key cleared.' });
      }
    } catch {
      setTestResult({ success: false, message: 'Failed to save key.' });
    } finally {
      setIsSaving(false);
    }
  };

  const handleTest = async () => {
    setIsTesting(true);
    setTestResult(null);
    const result = await validateApiKey(inputKey);
    setIsTesting(false);
    if (result.valid) {
      setTestResult({ success: true, message: 'Connection successful! Your key is working.' });
    } else {
      setTestResult({ success: false, message: result.error || 'Validation failed.' });
    }
  };

  const handleClear = async () => {
    setInputKey('');
    await saveApiKey('');
    setSource('none');
    setInputKey(getActiveApiKey());
    setTestResult({ success: true, message: 'Custom key reset.' });
  };

  const openGoogleAIStudio = () => {
    WebBrowser.openBrowserAsync(CONSOLE_URL);
  };

  return (
    <Surface tone="soft" className="rounded-lg p-5 gap-4">
      <View className="flex-row items-center justify-between">
        <View className="flex-row items-center">
          <Key size={16} color={colors.accent} strokeWidth={2} />
          <Text className="font-sans-semi text-sm text-fg ml-2">Google AI key</Text>
        </View>

        <Pill tone={source === 'none' ? colors.error : colors.accent} size="sm">
          {source === 'custom' ? 'Your key' : 'Not set'}
        </Pill>
      </View>

      <View className="gap-1.5">
        <View className="flex-row items-center bg-surface-warm rounded-md border border-border/60 px-3.5 py-2">
          <TextInput
            value={inputKey}
            onChangeText={(text) => {
              setInputKey(text);
              if (testResult) setTestResult(null);
            }}
            placeholder="AIzaSy..."
            placeholderTextColor={colors.fgTertiary}
            secureTextEntry={!showKey}
            autoCapitalize="none"
            autoCorrect={false}
            className="flex-1 font-sans text-sm text-fg py-1"
            style={noFocusRing}
            selectionColor={colors.accent}
          />
          <Pressable
            onPress={() => setShowKey(!showKey)}
            hitSlop={8}
            className="p-1.5 ml-1"
            accessibilityLabel={showKey ? 'Hide API Key' : 'Show API Key'}
          >
            {showKey ? (
              <EyeOff size={15} color={colors.fgSecondary} />
            ) : (
              <Eye size={15} color={colors.fgSecondary} />
            )}
          </Pressable>
        </View>
      </View>

      {testResult && (
        <View
          className="p-3 rounded-md flex-row items-start gap-2 border"
          style={{
            backgroundColor: testResult.success ? `${colors.accent}1A` : `${colors.error}1A`,
            borderColor: testResult.success ? `${colors.accent}33` : `${colors.error}33`,
          }}
        >
          {testResult.success ? (
            <Icon name="check" size={15} color={colors.accent} />
          ) : (
            <AlertCircle size={15} color={colors.error} style={{ marginTop: 2 }} />
          )}
          <Text
            className="font-sans text-sm flex-1"
            style={{ color: testResult.success ? colors.accent : colors.error }}
          >
            {testResult.message}
          </Text>
        </View>
      )}

      <View className="flex-row items-center gap-2 pt-1">
        <Button onPress={handleSave} disabled={isSaving} variant="primary" size="sm" className="flex-1" icon="check">
          {isSaving ? 'Saving...' : 'Save'}
        </Button>

        <Button
          onPress={handleTest}
          disabled={isTesting || !inputKey.trim()}
          variant="quiet"
          size="sm"
          icon="sparkles"
        >
          {isTesting ? 'Testing...' : 'Test'}
        </Button>

        {source === 'custom' && (
          <IconButton icon="trash" label="Clear custom key" onPress={handleClear} />
        )}
      </View>

      <Pressable
        onPress={openGoogleAIStudio}
        className="flex-row items-center justify-between pt-2 border-t border-border/40"
      >
        <Text className="flex-1 font-sans text-sm text-fg-secondary mr-3">
          Need a key? It's free.
        </Text>
        <View className="flex-row items-center">
          <Text className="font-sans-medium text-sm text-accent mr-1">Google AI Studio</Text>
          <Icon name="arrowUpRight" size={12} color={colors.accent} />
        </View>
      </Pressable>
    </Surface>
  );
}
