import { useCallback, useState } from "react";
import {
  Alert,
  Modal,
  Platform,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useTheme } from "@/themes/ThemeContext";

type DialogButton = {
  text: string;
  style?: "default" | "cancel" | "destructive";
  onPress?: () => void;
};

/** Alert.alert is a no-op on react-native-web; render an in-app dialog there. */
export function useAppAlert() {
  const { theme } = useTheme();
  const [dialog, setDialog] = useState<{
    title: string;
    message?: string;
    buttons: DialogButton[];
  } | null>(null);

  const showAlert = useCallback(
    (title: string, message?: string, buttons?: DialogButton[]) => {
      const list = buttons?.length ? buttons : [{ text: "OK" }];
      if (Platform.OS !== "web") {
        Alert.alert(title, message, list);
        return;
      }
      setDialog({ title, message, buttons: list });
    },
    []
  );

  const close = (button?: DialogButton) => {
    setDialog(null);
    button?.onPress?.();
  };

  const cancelButton = dialog?.buttons.find((b) => b.style === "cancel");
  const element = dialog ? (
    <Modal
      visible
      transparent
      animationType="fade"
      onRequestClose={() => close(cancelButton)}
    >
      <View style={styles.overlay}>
        <TouchableOpacity
          style={StyleSheet.absoluteFill}
          activeOpacity={1}
          onPress={() => close(cancelButton)}
        />
        <View style={[styles.card, { backgroundColor: theme.surface }]}>
          <Text style={[styles.title, { color: theme.text }]}>{dialog.title}</Text>
          {!!dialog.message && (
            <Text style={[styles.message, { color: theme.muted }]}>
              {dialog.message}
            </Text>
          )}
          {dialog.buttons.map((button) => (
            <TouchableOpacity
              key={button.text}
              style={[
                styles.button,
                button.style === "destructive" && styles.destructiveButton,
              ]}
              onPress={() => close(button)}
            >
              <Text
                style={[
                  styles.buttonText,
                  {
                    color:
                      button.style === "destructive"
                        ? "#FFFFFF"
                        : button.style === "cancel"
                          ? theme.muted
                          : theme.accent,
                  },
                ]}
              >
                {button.text}
              </Text>
            </TouchableOpacity>
          ))}
        </View>
      </View>
    </Modal>
  ) : null;

  return [showAlert, element] as const;
}

const styles = StyleSheet.create({
  overlay: {
    flex: 1,
    backgroundColor: "rgba(0,0,0,0.6)",
    alignItems: "center",
    justifyContent: "center",
    padding: 24,
  },
  card: {
    width: "100%",
    maxWidth: 360,
    borderRadius: 20,
    padding: 24,
  },
  title: {
    fontSize: 18,
    fontWeight: "800",
    marginBottom: 8,
  },
  message: {
    fontSize: 14,
    lineHeight: 20,
    marginBottom: 20,
  },
  button: {
    paddingVertical: 12,
    paddingHorizontal: 16,
    borderRadius: 12,
    alignItems: "center",
    marginTop: 8,
  },
  destructiveButton: {
    backgroundColor: "#FF6B6B",
  },
  buttonText: {
    fontSize: 15,
    fontWeight: "700",
  },
});
