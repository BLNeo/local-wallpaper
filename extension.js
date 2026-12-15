/* extension.js
 *
 * This program is free software: you can redistribute it and/or modify
 * it under the terms of the GNU General Public License as published by
 * the Free Software Foundation, either version 2 of the License, or
 * (at your option) any later version.
 *
 * This program is distributed in the hope that it will be useful,
 * but WITHOUT ANY WARRANTY; without even the implied warranty of
 * MERCHANTABILITY or FITNESS FOR A PARTICULAR PURPOSE.  See the
 * GNU General Public License for more details.
 *
 * You should have received a copy of the GNU General Public License
 * along with this program.  If not, see <http://www.gnu.org/licenses/>.
 *
 * SPDX-License-Identifier: GPL-2.0-or-later
 */

import Gio from 'gi://Gio';
import GObject from 'gi://GObject';
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

import VideoWallpaper from './videoWallpaper.js';

const IMAGE_EXTENSIONS = new Set([
    'avif', 'bmp', 'gif', 'jpeg', 'jpg', 'png', 'tif', 'tiff', 'webp',
]);
const VIDEO_EXTENSIONS = new Set(['mp4', 'm4v', 'mkv', 'webm', 'mov', 'avi', 'ogv']);

const Indicator = GObject.registerClass(
class Indicator extends PanelMenu.Button {
    _init(iconFile, onNext, onPauseChanged) {
        super._init(0.0, _('Local Wallpaper'));

        this._onNext = onNext;
        this._onPauseChanged = onPauseChanged;

        this.add_child(new St.Icon({
            gicon: new Gio.FileIcon({file: iconFile}),
            style_class: 'system-status-icon',
        }));

        const nextItem = new PopupMenu.PopupMenuItem(_('下一张'));
        nextItem.connect('activate', () => {
            this._onNext();
        });
        this.menu.addMenuItem(nextItem);

        this._isPaused = false;
        this._pauseItem = new PopupMenu.PopupMenuItem(_('暂停自动更换'));
        this._pauseItem.connect('activate', () => {
            this._isPaused = !this._isPaused;
            this._pauseItem.label.text = this._isPaused
                ? _('开启自动更换')
                : _('暂停自动更换');
            this._onPauseChanged(this._isPaused);
        });
        this.menu.addMenuItem(this._pauseItem);

        this.menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());

        const settingsItem = new PopupMenu.PopupMenuItem(_('设置'));
        settingsItem.connect('activate', () => {
            this._openPreferences?.();
        });
        this.menu.addMenuItem(settingsItem);
    }
});

export default class LocalWallpaperExtension extends Extension {
    enable() {
        this._settings = this.getSettings();
        this._backgroundSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.background',
        });
        this._interfaceSettings = new Gio.Settings({
            schema_id: 'org.gnome.desktop.interface',
        });
        this._isPaused = false;
        this._timeoutId = 0;
        this._currentVideoUri = null;
        this._videoWallpaper = null;
        this._notifyOnVideoError = false;
        this._mediaFolderPath = null;
        this._mediaCache = null;
        this._mediaMonitor = null;
        this._mediaMonitorChangedId = 0;

        this._indicator = new Indicator(
            this.dir.get_child('icon1.svg'),
            () => this._setRandomWallpaper(true),
            isPaused => this._setPaused(isPaused)
        );
        this._indicator._openPreferences = () => this.openPreferences();
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        this._folderChangedId = this._settings.connect('changed::folder-path', () => {
            this._setRandomWallpaper(true);
            this._restartTimer();
        });
        this._intervalChangedId = this._settings.connect('changed::interval-seconds', () => {
            this._restartTimer();
        });

        this._restartTimer();
    }

    disable() {
        this._stopTimer();
        this._videoWallpaper?.destroy();
        this._videoWallpaper = null;
        this._stopMediaMonitor();
        this._currentVideoUri = null;
        this._settings.disconnect(this._folderChangedId);
        this._settings.disconnect(this._intervalChangedId);
        this._indicator.destroy();
        this._indicator = null;
        this._settings = null;
        this._backgroundSettings = null;
        this._interfaceSettings = null;
    }

    _setPaused(isPaused) {
        this._isPaused = isPaused;
        this._restartTimer();
    }

    _restartTimer() {
        this._stopTimer();

        if (this._isPaused || !this._settings.get_string('folder-path'))
            return;

        const interval = this._settings.get_int('interval-seconds');
        this._timeoutId = GLib.timeout_add_seconds(
            GLib.PRIORITY_DEFAULT,
            interval,
            () => {
                this._setRandomWallpaper(false);
                return GLib.SOURCE_CONTINUE;
            }
        );
    }

    _stopTimer() {
        if (this._timeoutId === 0)
            return;

        GLib.Source.remove(this._timeoutId);
        this._timeoutId = 0;
    }

    _setRandomWallpaper(notifyOnError) {
        const folderPath = this._settings.get_string('folder-path');
        if (!folderPath) {
            this._stopCurrentVideo();
            if (notifyOnError)
                Main.notify(_('请先在“设置”中选择壁纸文件夹。'));
            return;
        }

        let media;
        try {
            media = this._getMedia(folderPath);
        } catch (error) {
            this._stopCurrentVideo();
            logError(error, '[local-wallpaper] 无法读取壁纸文件夹');
            if (notifyOnError)
                Main.notify(_('无法读取壁纸文件夹，请检查文件夹路径和权限。'));
            return;
        }

        if (media.length === 0) {
            this._stopCurrentVideo();
            if (notifyOnError)
                Main.notify(_('壁纸文件夹中没有找到支持的图片或视频。'));
            return;
        }

        const wallpaperKey = this._getActiveWallpaperKey();
        const currentUri = this._currentVideoUri || this._backgroundSettings.get_string(wallpaperKey);
        const differentMedia = media.filter(item => item.file.get_uri() !== currentUri);
        const candidates = differentMedia.length > 0 ? differentMedia : media;
        const item = candidates[Math.floor(Math.random() * candidates.length)];

        try {
            if (item.isVideo) {
                if (this._currentVideoUri === item.file.get_uri())
                    return;
                this._notifyOnVideoError = notifyOnError;
                if (!this._videoWallpaper) {
                    this._videoWallpaper = new VideoWallpaper(error => {
                        this._currentVideoUri = null;
                        logError(error, '[local-wallpaper] 视频壁纸播放失败');
                        if (this._notifyOnVideoError)
                            Main.notify(_('视频壁纸播放失败'), error.message);
                    });
                }
                this._currentVideoUri = item.file.get_uri();
                this._videoWallpaper.play(item.file);
            } else {
                this._backgroundSettings.set_string(wallpaperKey, item.file.get_uri());
                this._videoWallpaper?.stop();
                this._currentVideoUri = null;
            }
        } catch (error) {
            this._stopCurrentVideo();
            logError(error, '[local-wallpaper] 无法切换壁纸');
            if (notifyOnError)
                Main.notify(_('无法切换壁纸'), error.message);
        }
    }

    _getActiveWallpaperKey() {
        return this._interfaceSettings.get_string('color-scheme') === 'prefer-dark'
            ? 'picture-uri-dark'
            : 'picture-uri';
    }

    _stopCurrentVideo() {
        this._videoWallpaper?.stop();
        this._currentVideoUri = null;
    }

    _stopMediaMonitor() {
        if (!this._mediaMonitor)
            return;

        this._mediaMonitor.disconnect(this._mediaMonitorChangedId);
        this._mediaMonitor.cancel();
        this._mediaMonitor = null;
        this._mediaMonitorChangedId = 0;
    }

    _watchMediaFolder(folderPath) {
        if (folderPath === this._mediaFolderPath)
            return;

        this._stopMediaMonitor();
        this._mediaFolderPath = folderPath;
        this._mediaCache = null;

        try {
            this._mediaMonitor = Gio.File.new_for_path(folderPath).monitor_directory(
                Gio.FileMonitorFlags.WATCH_MOVES,
                null
            );
            this._mediaMonitorChangedId = this._mediaMonitor.connect('changed', () => {
                this._mediaCache = null;
            });
        } catch (error) {
            logError(error, '[local-wallpaper] 无法监视壁纸文件夹');
        }
    }

    _getMedia(folderPath) {
        this._watchMediaFolder(folderPath);
        if (this._mediaCache)
            return this._mediaCache;

        const folder = Gio.File.new_for_path(folderPath);
        const enumerator = folder.enumerate_children(
            'standard::name,standard::type',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            null
        );
        const media = [];

        try {
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                if (info.get_file_type() !== Gio.FileType.REGULAR)
                    continue;

                const name = info.get_name();
                if (name.startsWith('.'))
                    continue;
                const extension = name.includes('.')
                    ? name.slice(name.lastIndexOf('.') + 1).toLowerCase()
                    : '';
                if (IMAGE_EXTENSIONS.has(extension) || VIDEO_EXTENSIONS.has(extension)) {
                    media.push({
                        file: folder.get_child(name),
                        isVideo: VIDEO_EXTENSIONS.has(extension),
                    });
                }
            }
        } finally {
            enumerator.close(null);
        }

        if (this._mediaMonitor)
            this._mediaCache = media;

        return media;
    }
}
