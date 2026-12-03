import { createElement } from "react";
import { Language } from "@/types/language";
import { notifications } from "@mantine/notifications";
import translate from "@/utils/helpers/translate";
import { outlineIcons } from "@/components/icons";

type NotificationPosition = "top-left" | "top-right" | "bottom-left" | "bottom-right"; // Simulate the NotificationPosition type

// The platform's two toasts. Same corner (bottom, on the reading-end side), an icon as well as a
// color (never color-only), and errors stay a little longer so they can be read.
export function notifyError({ language, title, message }: { language: Language; title?: string; message: string }) {
  notifications.show({
    title: title || false,
    message,
    color: "red",
    icon: createElement(outlineIcons.XMarkCircle, { size: 18 }),
    autoClose: 6000,
    dir: translate(language, "ltr", "rtl"),
    position: translate(language, "bottom-right", "bottom-left") as NotificationPosition,
    radius: "md",
  });
}

export function notifySuccess({ language, title, message }: { language: Language; title?: string; message: string }) {
  notifications.show({
    title: title || false,
    message,
    // Success semantics specifically - not the same "teal" used for primary CTA buttons
    // elsewhere (see theme.ts), which now resolves to the accent gold and would be the wrong
    // color for a success toast.
    color: "green",
    icon: createElement(outlineIcons.CheckCircle, { size: 18 }),
    dir: translate(language, "ltr", "rtl"),
    position: translate(language, "bottom-right", "bottom-left") as NotificationPosition,
    radius: "md",
  });
}
