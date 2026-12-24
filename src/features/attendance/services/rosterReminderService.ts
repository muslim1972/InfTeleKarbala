import { sendRosterReminders } from '../../../services/notifications';

/**
 * تذكير انتهاء جداول المناوبة (D91): للمسؤول المباشر حصراً، مرة في اليوم لكل جدول.
 * الخادم يحدد الجداول والمستلمين ويمنع التكرار (ntf_roster_reminders، D274).
 */
export const rosterReminderService = {
  async checkAndSendRosterReminders(): Promise<void> {
    await sendRosterReminders();
  },
};
