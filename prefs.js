import Adw from 'gi://Adw';
import Gio from 'gi://Gio';
import Gtk from 'gi://Gtk';

import {ExtensionPreferences} from 'resource:///org/gnome/Shell/Extensions/js/extensions/prefs.js';

export default class LocalWallpaperPreferences extends ExtensionPreferences {
    fillPreferencesWindow(window) {
        const settings = this.getSettings();
        const page = new Adw.PreferencesPage({
            title: '壁纸',
            icon_name: 'preferences-desktop-wallpaper-symbolic',
        });
        const group = new Adw.PreferencesGroup();

        const folderRow = new Adw.ActionRow({
            title: '壁纸文件夹',
            use_markup: false,
        });
        folderRow.add_prefix(new Gtk.Image({icon_name: 'folder-symbolic'}));

        const chooseFolderButton = new Gtk.Button({
            icon_name: 'folder-open-symbolic',
            valign: Gtk.Align.CENTER,
            tooltip_text: '选择文件夹',
        });
        chooseFolderButton.connect('clicked', () => {
            const dialog = new Gtk.FileDialog({title: '选择壁纸文件夹'});
            dialog.select_folder(window, null, (source, result) => {
                try {
                    // 只保存能解析为本地路径的目录。
                    const path = source.select_folder_finish(result)?.get_path();
                    if (path)
                        settings.set_string('folder-path', path);
                } catch (error) {
                    if (!error.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                        console.error(`[local-wallpaper] 选择文件夹失败：${error.message}`);
                }
            });
        });
        folderRow.add_suffix(chooseFolderButton);
        folderRow.activatable_widget = chooseFolderButton;
        group.add(folderRow);

        const updateFolder = () => {
            folderRow.subtitle = settings.get_string('folder-path') || '未选择文件夹';
        };
        // 打开设置时显示当前路径，之后跟随配置变化更新。
        settings.connect('changed::folder-path', updateFolder);
        updateFolder();

        // 双向绑定轮播间隔，单位为秒。
        const intervalRow = Adw.SpinRow.new_with_range(1, 86400, 1);
        intervalRow.title = '自动更换间隔（秒）';
        intervalRow.add_prefix(new Gtk.Image({icon_name: 'preferences-system-time-symbolic'}));
        settings.bind('interval-seconds', intervalRow, 'value', Gio.SettingsBindFlags.DEFAULT);
        group.add(intervalRow);

        page.add(group);
        window.add(page);
        window.set_default_size(560, 360);
    }
}
