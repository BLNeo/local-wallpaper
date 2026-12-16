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
import GLib from 'gi://GLib';
import St from 'gi://St';

import {Extension, gettext as _} from 'resource:///org/gnome/shell/extensions/extension.js';
import * as PanelMenu from 'resource:///org/gnome/shell/ui/panelMenu.js';
import * as PopupMenu from 'resource:///org/gnome/shell/ui/popupMenu.js';
import * as Main from 'resource:///org/gnome/shell/ui/main.js';

const IMAGE_PATTERN = /\.(avif|bmp|gif|jpe?g|png|tiff?|webp)$/i;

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
        this._indicator = this._createIndicator();
        Main.panel.addToStatusArea(this.uuid, this._indicator);

        // 切换目录后立即更换壁纸，并从此刻重新计算轮播间隔。
        this._folderChangedId = this._settings.connect('changed::folder-path', () => {
            this._clearFolder();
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
        this._clearFolder();
        this._settings.disconnect(this._folderChangedId);
        this._settings.disconnect(this._intervalChangedId);
        this._indicator.destroy();
        this._indicator = null;
        this._settings = null;
        this._backgroundSettings = null;
        this._interfaceSettings = null;
    }

    _createIndicator() {
        const button = new PanelMenu.Button(0.0, _('Local Wallpaper'));
        button.add_child(new St.Icon({
            gicon: new Gio.FileIcon({file: this.dir.get_child('icon1.svg')}),
            style_class: 'system-status-icon',
        }));

        const {menu} = button;
        menu.addAction(_('下一张'), () => this._setRandomWallpaper(true));
        // 暂停只影响定时轮播，仍可手动切换壁纸。
        const pauseItem = menu.addAction(_('暂停自动更换'), () => {
            this._isPaused = !this._isPaused;
            pauseItem.label.text = this._isPaused ? _('开启自动更换') : _('暂停自动更换');
            this._restartTimer();
        });
        menu.addMenuItem(new PopupMenu.PopupSeparatorMenuItem());
        menu.addAction(_('设置'), () => this.openPreferences());
        return button;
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

    // 自动轮播出错时不弹通知，避免反复打扰用户。
    _setRandomWallpaper(notifyOnError) {
        const folderPath = this._settings.get_string('folder-path');
        if (!folderPath) {
            if (notifyOnError)
                Main.notify(_('请先在“设置”中选择壁纸文件夹。'));
            return;
        }

        let images;
        try {
            images = this._getImages(folderPath);
        } catch (error) {
            logError(error, '[local-wallpaper] 无法读取壁纸文件夹');
            if (notifyOnError)
                Main.notify(_('无法读取壁纸文件夹，请检查文件夹路径和权限。'));
            return;
        }

        if (images.length === 0) {
            if (notifyOnError)
                Main.notify(_('壁纸文件夹中没有找到支持的图片。'));
            return;
        }

        const wallpaperKey = this._getActiveWallpaperKey();
        const currentUri = this._backgroundSettings.get_string(wallpaperKey);
        // 若抽到当前壁纸，随机向前移动 1 到 n−1 个位置，保证其余图片被选中的概率相同。
        let index = Math.floor(Math.random() * images.length);
        if (images[index] === currentUri) {
            if (images.length === 1)
                return;
            const offset = 1 + Math.floor(Math.random() * (images.length - 1));
            index = (index + offset) % images.length;
        }

        try {
            if (!this._backgroundSettings.set_string(wallpaperKey, images[index]))
                throw new Error(_('无法写入系统壁纸设置。'));
        } catch (error) {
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

    _clearFolder() {
        this._imageCache = null;
        if (this._imageMonitor) {
            this._imageMonitor.disconnect(this._imageMonitorChangedId);
            this._imageMonitor.cancel();
            this._imageMonitor = null;
        }
    }

    _watchImageFolder(folder) {
        try {
            this._imageMonitor = folder.monitor_directory(Gio.FileMonitorFlags.WATCH_MOVES, null);
            // 批量增删文件时只清空缓存，等下次切换壁纸再扫描。
            this._imageMonitorChangedId = this._imageMonitor.connect('changed', () => {
                this._imageCache = null;
            });
        } catch (error) {
            logError(error, '[local-wallpaper] 无法监视壁纸文件夹');
        }
    }

    _getImages(folderPath) {
        // 空数组表示已扫描但没有图片，也可以复用。
        if (this._imageCache)
            return this._imageCache;

        const folder = Gio.File.new_for_path(folderPath);
        if (!this._imageMonitor)
            this._watchImageFolder(folder);
        const enumerator = folder.enumerate_children(
            'standard::name,standard::type',
            Gio.FileQueryInfoFlags.NOFOLLOW_SYMLINKS,
            null
        );
        const images = [];

        try {
            let info;
            while ((info = enumerator.next_file(null)) !== null) {
                if (info.get_file_type() !== Gio.FileType.REGULAR)
                    continue;

                const name = info.get_name();
                if (!name.startsWith('.') && IMAGE_PATTERN.test(name))
                    images.push(folder.get_child(name).get_uri());
            }
        } finally {
            enumerator.close(null);
        }

        // 无法监视目录时不缓存，避免遗漏后续新增的图片。
        if (this._imageMonitor)
            this._imageCache = images;

        return images;
    }
}
