import { useState } from "react";
import { useNavigate } from "react-router-dom";
import { Popover, ScrollArea } from "@mantine/core";
import { useLanguage } from "@/context/LanguageContext";
import { navIcons } from "@/components/icons";
import ErrorAlert from "@/components/ui/error-alert";
import paths from "@/utils/constants/paths";
import LoadingSection from "@/components/ui/sections/loading";
import { AppNotification } from "@/types/workflow";
import { timeSince, workflowDocumentPath } from "./workflow-labels";
import { useNotifications } from "./use-workflow";

/** The user's internal notifications: an unread count, the latest ones, and a link to each document. */
export default function NotificationBell({ onNavigate }: { onNavigate?: () => void }) {
  const { translate, language } = useLanguage();
  const navigate = useNavigate();
  const [opened, setOpened] = useState(false);
  const { unread, rows, error, refresh, markRead } = useNotifications();
  const label = unread ? translate(`Notifications (${unread} unread)`, `الإشعارات (${unread} غير مقروء)`) : translate("Notifications", "الإشعارات");

  function open(n: AppNotification) {
    if (!n.readAt) markRead({ ids: [n._id] });
    setOpened(false);
    onNavigate?.();
    if (n.entity === "WorkflowInstance") navigate(workflowDocumentPath(n.entityId));
    // A GP request notification carries the project id.
    if (n.entity === "CommercialGpRequest") navigate(`/${paths.commercial}/${paths.commercialProjects}/${n.entityId}?tab=approvals`);
  }

  return (
    <Popover
      opened={opened}
      onChange={setOpened}
      position="bottom"
      withArrow
      shadow="md"
      radius="md"
      width={340}
      trapFocus
      returnFocus
      withinPortal
      zIndex={400}
    >
      <Popover.Target>
        <button
          type="button"
          onClick={() => {
            if (!opened) refresh(true);
            setOpened((v) => !v);
          }}
          aria-label={label}
          title={label}
          aria-expanded={opened}
          data-testid="notification-bell"
          className="relative flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-ink-muted outline-none transition-colors duration-100 hover:bg-surface-hover hover:text-ink focus-visible:ring-2 focus-visible:ring-primary-400 motion-reduce:transition-none"
        >
          <navIcons.Bell size={18} aria-hidden />
          {unread > 0 && (
            <span aria-hidden data-testid="notification-count" className="absolute -end-0.5 -top-0.5 flex h-4 min-w-4 items-center justify-center rounded-full bg-red-600 px-1 text-[10px] font-semibold leading-none text-white">
              {unread > 99 ? "99+" : unread}
            </span>
          )}
        </button>
      </Popover.Target>
      <Popover.Dropdown p={0} maw="calc(100vw - 16px)" dir={translate("ltr", "rtl")}>
        <div className="flex items-center justify-between gap-2 border-b border-line px-3 py-2">
          <h4>{translate("Notifications", "الإشعارات")}</h4>
          {unread > 0 && (
            <button type="button" onClick={() => markRead({ all: true })} className="text-xs font-medium text-primary-600 hover:underline dark:text-primary-400">
              {translate("Mark all as read", "تحديد الكل كمقروء")}
            </button>
          )}
        </div>
        {error ? (
          <div className="p-3">
            <ErrorAlert error={error} radius="sm" />
          </div>
        ) : !rows ? (
          <div className="px-3">
            <LoadingSection variant="inline" />
          </div>
        ) : rows.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-ink-muted">{translate("No notifications yet.", "لا توجد إشعارات بعد.")}</p>
        ) : (
          <ScrollArea.Autosize mah={380}>
            <ul className="divide-y divide-line">
              {rows.map((n) => (
                <li key={n._id}>
                  <button type="button" onClick={() => open(n)} className="flex w-full items-start gap-2.5 px-3 py-2.5 text-start outline-none hover:bg-surface-hover focus-visible:bg-surface-hover">
                    <span aria-hidden className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${n.readAt ? "bg-transparent" : "bg-blue-500"}`} />
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className={`break-words text-[13px] ${n.readAt ? "text-ink-secondary" : "font-semibold text-ink"}`}>{translate(n.titleEn, n.titleAr)}</span>
                      {translate(n.bodyEn, n.bodyAr) && <span className="break-words text-xs text-ink-muted">{translate(n.bodyEn, n.bodyAr)}</span>}
                      <span className="text-[11px] text-ink-muted">{timeSince(n.createdAt, language)}</span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </ScrollArea.Autosize>
        )}
      </Popover.Dropdown>
    </Popover>
  );
}
