/* eslint-disable @typescript-eslint/no-explicit-any */
import {
  DanmakuFilterConfig,
  Favorite,
  IStorage,
  LocalSettingsSyncRecord,
  PlayRecord,
  SetLocalSettingsSyncOptions,
  SetLocalSettingsSyncResult,
  SkipConfig,
} from './types';
import { AdminConfig } from './admin.types';
import { BookReadRecord, BookShelfItem } from './book.types';
import { MangaReadRecord, MangaShelfItem } from './manga.types';

type AnyRecord = Record<string, any>;

/**
 * Server-side in-memory fallback for `NEXT_PUBLIC_STORAGE_TYPE=localstorage`.
 *
 * In localStorage mode the browser keeps user data locally, but a number of
 * server routes (search, notifications, source scripts, favorites/history
 * compatibility endpoints, ...) still call the shared `db`/`getStorage()`
 * helpers. Previously `createStorage()` returned `null`, so those routes threw
 * `Cannot read properties of null` and answered HTTP 500 — which broke search
 * and produced noisy errors on every page.
 *
 * This implementation is intentionally process-local: it never throws, keeps
 * small state (global values / notifications / source scripts) consistent
 * within one server instance, and returns empty defaults for everything else.
 */
export class LocalFallbackStorage implements IStorage {
  private users = new Map<string, string>();
  private playRecords = new Map<string, Map<string, PlayRecord>>();
  private favorites = new Map<string, Map<string, Favorite>>();
  private musicPlayRecords = new Map<string, Map<string, any>>();
  private mangaShelf = new Map<string, Map<string, MangaShelfItem>>();
  private mangaReadRecords = new Map<string, Map<string, MangaReadRecord>>();
  private bookShelf = new Map<string, Map<string, BookShelfItem>>();
  private bookReadRecords = new Map<string, Map<string, BookReadRecord>>();
  private searchHistory = new Map<string, string[]>();
  private skipConfigs = new Map<string, Map<string, SkipConfig>>();
  private danmakuFilterConfigs = new Map<string, DanmakuFilterConfig>();
  private globalValues = new Map<string, string>();
  private notifications = new Map<string, any[]>();
  private lastFavoriteCheckTime = new Map<string, number>();
  private pushSubscriptions = new Map<string, any[]>();
  private telegramBindings = new Map<string, any>();
  private telegramBindSessions = new Map<string, any>();
  private tvboxTokens = new Map<string, string>();
  private localSettings = new Map<string, LocalSettingsSyncRecord>();
  private userEmails = new Map<string, string>();
  private emailPreferences = new Map<string, boolean>();
  private movieRequests = new Map<string, any>();
  private userMovieRequests = new Map<string, string[]>();

  private bucket<T>(map: Map<string, Map<string, T>>, userName: string): Map<string, T> {
    let bucket = map.get(userName);
    if (!bucket) {
      bucket = new Map<string, T>();
      map.set(userName, bucket);
    }
    return bucket;
  }

  private isOwner(userName: string): boolean {
    return !!process.env.USERNAME && userName === process.env.USERNAME;
  }

  // ---- 播放记录 ----
  async getPlayRecord(userName: string, key: string): Promise<PlayRecord | null> {
    return this.bucket(this.playRecords, userName).get(key) ?? null;
  }
  async setPlayRecord(userName: string, key: string, record: PlayRecord): Promise<void> {
    this.bucket(this.playRecords, userName).set(key, record);
  }
  async getAllPlayRecords(userName: string): Promise<{ [key: string]: PlayRecord }> {
    return Object.fromEntries(this.bucket(this.playRecords, userName));
  }
  async deletePlayRecord(userName: string, key: string): Promise<void> {
    this.bucket(this.playRecords, userName).delete(key);
  }
  async deletePlayRecords(userName: string, keys: string[]): Promise<void> {
    const bucket = this.bucket(this.playRecords, userName);
    keys.forEach((key) => bucket.delete(key));
  }
  async cleanupOldPlayRecords(_userName: string): Promise<void> {}
  async migratePlayRecords(_userName: string): Promise<void> {}

  // ---- 收藏 ----
  async getFavorite(userName: string, key: string): Promise<Favorite | null> {
    return this.bucket(this.favorites, userName).get(key) ?? null;
  }
  async setFavorite(userName: string, key: string, favorite: Favorite): Promise<void> {
    this.bucket(this.favorites, userName).set(key, favorite);
  }
  async getAllFavorites(userName: string): Promise<{ [key: string]: Favorite }> {
    return Object.fromEntries(this.bucket(this.favorites, userName));
  }
  async deleteFavorite(userName: string, key: string): Promise<void> {
    this.bucket(this.favorites, userName).delete(key);
  }
  async migrateFavorites(_userName: string): Promise<void> {}

  // ---- 音乐播放记录 ----
  async getMusicPlayRecord(userName: string, key: string): Promise<any | null> {
    return this.bucket(this.musicPlayRecords, userName).get(key) ?? null;
  }
  async setMusicPlayRecord(userName: string, key: string, record: any): Promise<void> {
    this.bucket(this.musicPlayRecords, userName).set(key, record);
  }
  async batchSetMusicPlayRecords(
    userName: string,
    records: { key: string; record: any }[]
  ): Promise<void> {
    const bucket = this.bucket(this.musicPlayRecords, userName);
    records.forEach(({ key, record }) => bucket.set(key, record));
  }
  async getAllMusicPlayRecords(userName: string): Promise<{ [key: string]: any }> {
    return Object.fromEntries(this.bucket(this.musicPlayRecords, userName));
  }
  async deleteMusicPlayRecord(userName: string, key: string): Promise<void> {
    this.bucket(this.musicPlayRecords, userName).delete(key);
  }
  async clearAllMusicPlayRecords(userName: string): Promise<void> {
    this.musicPlayRecords.delete(userName);
  }

  // ---- 用户 ----
  async verifyUser(userName: string, password: string): Promise<boolean> {
    if (!this.isOwner(userName)) return false;
    return !!process.env.PASSWORD && password === process.env.PASSWORD;
  }
  async checkUserExist(userName: string): Promise<boolean> {
    return this.isOwner(userName);
  }
  async changePassword(_userName: string, _newPassword: string): Promise<void> {}
  async deleteUser(userName: string): Promise<void> {
    this.playRecords.delete(userName);
    this.favorites.delete(userName);
    this.searchHistory.delete(userName);
    this.skipConfigs.delete(userName);
    this.notifications.delete(userName);
    this.users.delete(userName);
  }

  // ---- 搜索历史 ----
  async getSearchHistory(userName: string): Promise<string[]> {
    return [...(this.searchHistory.get(userName) || [])];
  }
  async addSearchHistory(userName: string, keyword: string): Promise<void> {
    const list = this.searchHistory.get(userName) || [];
    const next = [keyword, ...list.filter((item) => item !== keyword)].slice(0, 100);
    this.searchHistory.set(userName, next);
  }
  async deleteSearchHistory(userName: string, keyword?: string): Promise<void> {
    if (!keyword) {
      this.searchHistory.delete(userName);
      return;
    }
    this.searchHistory.set(
      userName,
      (this.searchHistory.get(userName) || []).filter((item) => item !== keyword)
    );
  }

  // ---- 漫画 ----
  async getMangaShelf(userName: string, key: string): Promise<MangaShelfItem | null> {
    return this.bucket(this.mangaShelf, userName).get(key) ?? null;
  }
  async setMangaShelf(userName: string, key: string, item: MangaShelfItem): Promise<void> {
    this.bucket(this.mangaShelf, userName).set(key, item);
  }
  async getAllMangaShelf(userName: string): Promise<{ [key: string]: MangaShelfItem }> {
    return Object.fromEntries(this.bucket(this.mangaShelf, userName));
  }
  async deleteMangaShelf(userName: string, key: string): Promise<void> {
    this.bucket(this.mangaShelf, userName).delete(key);
  }
  async getMangaReadRecord(userName: string, key: string): Promise<MangaReadRecord | null> {
    return this.bucket(this.mangaReadRecords, userName).get(key) ?? null;
  }
  async setMangaReadRecord(userName: string, key: string, record: MangaReadRecord): Promise<void> {
    this.bucket(this.mangaReadRecords, userName).set(key, record);
  }
  async getAllMangaReadRecords(userName: string): Promise<{ [key: string]: MangaReadRecord }> {
    return Object.fromEntries(this.bucket(this.mangaReadRecords, userName));
  }
  async deleteMangaReadRecord(userName: string, key: string): Promise<void> {
    this.bucket(this.mangaReadRecords, userName).delete(key);
  }
  async cleanupOldMangaReadRecords(_userName: string): Promise<void> {}

  // ---- 电子书 ----
  async getBookShelf(userName: string, key: string): Promise<BookShelfItem | null> {
    return this.bucket(this.bookShelf, userName).get(key) ?? null;
  }
  async setBookShelf(userName: string, key: string, item: BookShelfItem): Promise<void> {
    this.bucket(this.bookShelf, userName).set(key, item);
  }
  async getAllBookShelf(userName: string): Promise<{ [key: string]: BookShelfItem }> {
    return Object.fromEntries(this.bucket(this.bookShelf, userName));
  }
  async deleteBookShelf(userName: string, key: string): Promise<void> {
    this.bucket(this.bookShelf, userName).delete(key);
  }
  async getBookReadRecord(userName: string, key: string): Promise<BookReadRecord | null> {
    return this.bucket(this.bookReadRecords, userName).get(key) ?? null;
  }
  async setBookReadRecord(userName: string, key: string, record: BookReadRecord): Promise<void> {
    this.bucket(this.bookReadRecords, userName).set(key, record);
  }
  async getAllBookReadRecords(userName: string): Promise<{ [key: string]: BookReadRecord }> {
    return Object.fromEntries(this.bucket(this.bookReadRecords, userName));
  }
  async deleteBookReadRecord(userName: string, key: string): Promise<void> {
    this.bucket(this.bookReadRecords, userName).delete(key);
  }
  async cleanupOldBookReadRecords(_userName: string): Promise<void> {}

  // ---- 用户列表 / 配置 ----
  async getAllUsers(): Promise<string[]> {
    const names = new Set<string>(this.users.keys());
    if (process.env.USERNAME) names.add(process.env.USERNAME);
    return [...names];
  }
  async getAdminConfig(): Promise<AdminConfig | null> {
    return null;
  }
  async setAdminConfig(_config: AdminConfig): Promise<void> {}

  // ---- 跳过片头片尾 ----
  async getSkipConfig(userName: string, source: string, id: string): Promise<SkipConfig | null> {
    return this.bucket(this.skipConfigs, userName).get(`${source}+${id}`) ?? null;
  }
  async setSkipConfig(
    userName: string,
    source: string,
    id: string,
    config: SkipConfig
  ): Promise<void> {
    this.bucket(this.skipConfigs, userName).set(`${source}+${id}`, config);
  }
  async deleteSkipConfig(userName: string, source: string, id: string): Promise<void> {
    this.bucket(this.skipConfigs, userName).delete(`${source}+${id}`);
  }
  async getAllSkipConfigs(userName: string): Promise<{ [key: string]: SkipConfig }> {
    return Object.fromEntries(this.bucket(this.skipConfigs, userName));
  }
  async migrateSkipConfigs(_userName: string): Promise<void> {}

  // ---- 弹幕过滤 ----
  async getDanmakuFilterConfig(userName: string): Promise<DanmakuFilterConfig | null> {
    return this.danmakuFilterConfigs.get(userName) ?? null;
  }
  async setDanmakuFilterConfig(userName: string, config: DanmakuFilterConfig): Promise<void> {
    this.danmakuFilterConfigs.set(userName, config);
  }
  async deleteDanmakuFilterConfig(userName: string): Promise<void> {
    this.danmakuFilterConfigs.delete(userName);
  }

  async clearAllData(): Promise<void> {
    this.playRecords.clear();
    this.favorites.clear();
    this.musicPlayRecords.clear();
    this.mangaShelf.clear();
    this.mangaReadRecords.clear();
    this.bookShelf.clear();
    this.bookReadRecords.clear();
    this.searchHistory.clear();
    this.skipConfigs.clear();
    this.danmakuFilterConfigs.clear();
    this.globalValues.clear();
    this.notifications.clear();
    this.lastFavoriteCheckTime.clear();
    this.movieRequests.clear();
    this.userMovieRequests.clear();
  }

  // ---- 全局键值 ----
  async getGlobalValue(key: string): Promise<string | null> {
    return this.globalValues.get(key) ?? null;
  }
  async setGlobalValue(key: string, value: string): Promise<void> {
    this.globalValues.set(key, value);
  }
  async deleteGlobalValue(key: string): Promise<void> {
    this.globalValues.delete(key);
  }

  // ---- 通知 ----
  private notificationList(userName: string): any[] {
    let list = this.notifications.get(userName);
    if (!list) {
      list = [];
      this.notifications.set(userName, list);
    }
    return list;
  }
  async getNotifications(userName: string): Promise<any[]> {
    return [...this.notificationList(userName)];
  }
  async addNotification(userName: string, notification: any): Promise<void> {
    this.notificationList(userName).unshift(notification);
  }
  async markNotificationAsRead(userName: string, notificationId: string): Promise<void> {
    this.notificationList(userName).forEach((item) => {
      if (item.id === notificationId) item.read = true;
    });
  }
  async deleteNotification(userName: string, notificationId: string): Promise<void> {
    this.notifications.set(
      userName,
      this.notificationList(userName).filter((item) => item.id !== notificationId)
    );
  }
  async clearAllNotifications(userName: string): Promise<void> {
    this.notifications.set(userName, []);
  }
  async getUnreadNotificationCount(userName: string): Promise<number> {
    return this.notificationList(userName).filter((item) => !item.read).length;
  }

  async getLastFavoriteCheckTime(userName: string): Promise<number> {
    return this.lastFavoriteCheckTime.get(userName) ?? 0;
  }
  async setLastFavoriteCheckTime(userName: string, timestamp: number): Promise<void> {
    this.lastFavoriteCheckTime.set(userName, timestamp);
  }

  // ---- 求片 ----
  async updateLastMovieRequestTime(_userName: string, _timestamp: number): Promise<void> {}
  async getAllMovieRequests(): Promise<any[]> {
    return [...this.movieRequests.values()];
  }
  async getMovieRequest(requestId: string): Promise<any | null> {
    return this.movieRequests.get(requestId) ?? null;
  }
  async createMovieRequest(request: any): Promise<void> {
    this.movieRequests.set(request.id, request);
  }
  async updateMovieRequest(requestId: string, updates: Partial<any>): Promise<void> {
    const current = this.movieRequests.get(requestId);
    if (current) this.movieRequests.set(requestId, { ...current, ...updates });
  }
  async deleteMovieRequest(requestId: string): Promise<void> {
    this.movieRequests.delete(requestId);
  }
  async getUserMovieRequests(userName: string): Promise<string[]> {
    return [...(this.userMovieRequests.get(userName) || [])];
  }
  async addUserMovieRequest(userName: string, requestId: string): Promise<void> {
    const list = this.userMovieRequests.get(userName) || [];
    if (!list.includes(requestId)) list.push(requestId);
    this.userMovieRequests.set(userName, list);
  }
  async removeUserMovieRequest(userName: string, requestId: string): Promise<void> {
    this.userMovieRequests.set(
      userName,
      (this.userMovieRequests.get(userName) || []).filter((id) => id !== requestId)
    );
  }

  // ---- 新版用户 V2 ----
  async getUserInfoV2(userName: string): Promise<any | null> {
    if (!this.isOwner(userName)) return null;
    return {
      role: 'owner',
      banned: false,
      tags: [],
      created_at: 0,
      playrecord_migrated: true,
      favorite_migrated: true,
      skip_migrated: true,
      last_movie_request_time: 0,
      email: this.userEmails.get(userName) || '',
      emailNotifications: this.emailPreferences.get(userName) ?? false,
    };
  }
  async createUserV2(userName: string, password: string): Promise<void> {
    this.users.set(userName, password);
  }
  async verifyUserV2(userName: string, password: string): Promise<boolean> {
    return this.verifyUser(userName, password);
  }
  async updateUserInfoV2(_userName: string, _updates: any): Promise<void> {}
  async changePasswordV2(userName: string, newPassword: string): Promise<void> {
    this.users.set(userName, newPassword);
  }
  async checkUserExistV2(userName: string): Promise<boolean> {
    return this.isOwner(userName) || this.users.has(userName);
  }
  async getUserByOidcSub(_oidcSub: string): Promise<string | null> {
    return null;
  }
  async getUserListV2(): Promise<{ users: any[]; total: number }> {
    const users = process.env.USERNAME
      ? [
          {
            username: process.env.USERNAME,
            role: 'owner',
            banned: false,
            tags: [],
            created_at: 0,
          },
        ]
      : [];
    return { users, total: users.length };
  }
  async deleteUserV2(userName: string): Promise<void> {
    this.users.delete(userName);
  }
  async getUsersByTag(_tagName: string): Promise<string[]> {
    return [];
  }
  async getUserPasswordHash(_userName: string): Promise<string | null> {
    return null;
  }
  async createUserWithHashedPassword(userName: string): Promise<void> {
    this.users.set(userName, '');
  }

  // ---- 邮箱 / Web Push ----
  async getUserEmail(userName: string): Promise<string | null> {
    return this.userEmails.get(userName) ?? null;
  }
  async setUserEmail(userName: string, email: string): Promise<void> {
    this.userEmails.set(userName, email);
  }
  async getEmailNotificationPreference(userName: string): Promise<boolean> {
    return this.emailPreferences.get(userName) ?? false;
  }
  async setEmailNotificationPreference(userName: string, enabled: boolean): Promise<void> {
    this.emailPreferences.set(userName, enabled);
  }
  async upsertPushSubscription(userName: string, subscription: any): Promise<void> {
    const list = this.pushSubscriptions.get(userName) || [];
    const idx = list.findIndex((item) => item.endpoint === subscription.endpoint);
    if (idx >= 0) list[idx] = subscription;
    else list.push(subscription);
    this.pushSubscriptions.set(userName, list);
  }
  async getEnabledPushSubscriptions(userName: string): Promise<any[]> {
    return [...(this.pushSubscriptions.get(userName) || [])];
  }
  async deletePushSubscriptionByEndpoint(userName: string, endpoint: string): Promise<void> {
    this.pushSubscriptions.set(
      userName,
      (this.pushSubscriptions.get(userName) || []).filter((item) => item.endpoint !== endpoint)
    );
  }
  async deletePushSubscriptionsByTokenId(userName: string, tokenId: string): Promise<void> {
    this.pushSubscriptions.set(
      userName,
      (this.pushSubscriptions.get(userName) || []).filter((item) => item.tokenId !== tokenId)
    );
  }
  async deleteAllPushSubscriptions(userName: string): Promise<void> {
    this.pushSubscriptions.delete(userName);
  }
  async updatePushSubscriptionDeliveryStats(): Promise<void> {}

  // ---- Telegram ----
  async getTelegramBinding(userName: string): Promise<any | null> {
    return this.telegramBindings.get(userName) ?? null;
  }
  async getTelegramBindingByTelegramUserId(telegramUserId: string): Promise<any | null> {
    for (const binding of this.telegramBindings.values()) {
      if (binding.telegramUserId === telegramUserId) return binding;
    }
    return null;
  }
  async upsertTelegramBinding(binding: any): Promise<void> {
    this.telegramBindings.set(binding.username || binding.telegramUserId, binding);
  }
  async deleteTelegramBindingByUsername(userName: string): Promise<void> {
    this.telegramBindings.delete(userName);
  }
  async deleteTelegramBindingByTelegramUserId(telegramUserId: string): Promise<void> {
    for (const [key, binding] of this.telegramBindings) {
      if (binding.telegramUserId === telegramUserId) this.telegramBindings.delete(key);
    }
  }
  async getTelegramBindSession(code: string): Promise<any | null> {
    return this.telegramBindSessions.get(code) ?? null;
  }
  async upsertTelegramBindSession(session: any): Promise<void> {
    this.telegramBindSessions.set(session.code, session);
  }
  async markTelegramBindSessionUsed(code: string): Promise<void> {
    const session = this.telegramBindSessions.get(code);
    if (session) this.telegramBindSessions.set(code, { ...session, used: true });
  }

  // ---- TVBox 订阅 token ----
  async getTvboxSubscribeToken(userName: string): Promise<string | null> {
    return this.tvboxTokens.get(userName) ?? null;
  }
  async setTvboxSubscribeToken(userName: string, token: string): Promise<void> {
    this.tvboxTokens.set(userName, token);
  }
  async getUsernameByTvboxToken(token: string): Promise<string | null> {
    for (const [userName, value] of this.tvboxTokens) {
      if (value === token) return userName;
    }
    return null;
  }

  // ---- 本地设置云同步 ----
  async getUserLocalSettings(userName: string): Promise<LocalSettingsSyncRecord | null> {
    return this.localSettings.get(userName) ?? null;
  }
  async setUserLocalSettings(
    userName: string,
    payload: string,
    opts: SetLocalSettingsSyncOptions
  ): Promise<SetLocalSettingsSyncResult> {
    const current = this.localSettings.get(userName);
    if (
      opts.expectedVersion !== undefined &&
      current &&
      current.version !== opts.expectedVersion
    ) {
      return { ok: false, version: current.version, updatedAt: current.updatedAt };
    }
    const now = Date.now();
    const record: LocalSettingsSyncRecord = {
      payload,
      payloadMd5: opts.payloadMd5,
      payloadSize: opts.payloadSize,
      version: (current?.version ?? 0) + 1,
      updatedAt: now,
    };
    this.localSettings.set(userName, record);
    return { ok: true, version: record.version, updatedAt: now };
  }
}

let instance: LocalFallbackStorage | null = null;

export function getLocalFallbackStorage(): LocalFallbackStorage {
  if (!instance) {
    instance = new LocalFallbackStorage();
  }
  return instance;
}
