import Adw from 'gi://Adw';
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
            subtitle: settings.get_string('folder-path') || '未选择文件夹',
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
                    const folder = source.select_folder_finish(result);
                    if (folder)
                        settings.set_string('folder-path', folder.get_path());
                } catch (error) {
                    if (!error.matches(Gtk.DialogError, Gtk.DialogError.DISMISSED))
                        console.error(`[local-wallpaper] 选择文件夹失败：${error.message}`);
                }
            });
        });
        folderRow.add_suffix(chooseFolderButton);
        folderRow.activatable_widget = chooseFolderButton;
        group.add(folderRow);

        settings.connect('changed::folder-path', () => {
            folderRow.subtitle = settings.get_string('folder-path') || '未选择文件夹';
        });

        const intervalRow = new Adw.ActionRow({title: '周期'});
        intervalRow.add_prefix(new Gtk.Image({icon_name: 'preferences-system-time-symbolic'}));
        const intervalAdjustment = new Gtk.Adjustment({
            lower: 1,
            upper: 86400,
            step_increment: 1,
            page_increment: 10,
        });
        const intervalInput = Gtk.SpinButton.new(intervalAdjustment, 1, 0);
        intervalInput.set_numeric(true);
        intervalInput.set_update_policy(Gtk.SpinButtonUpdatePolicy.IF_VALID);
        intervalInput.set_value(settings.get_int('interval-seconds'));
        intervalInput.set_width_chars(String(settings.get_int('interval-seconds')).length);
        intervalInput.set_hexpand(false);
        intervalInput.set_alignment(0.5);
        intervalInput.set_valign(Gtk.Align.CENTER);
        intervalInput.set_tooltip_text('壁纸自动更换间隔，单位为秒');
        intervalInput.connect('changed', () => {
            const width = Math.max(1, intervalInput.get_text().length);
            if (intervalInput.get_width_chars() !== width)
                intervalInput.set_width_chars(width);
        });
        intervalInput.connect('notify::value', () => {
            const interval = Math.round(intervalInput.get_value());
            if (settings.get_int('interval-seconds') !== interval)
                settings.set_int('interval-seconds', interval);
        });
        intervalRow.add_suffix(intervalInput);

        const secondsLabel = new Gtk.Label({label: '秒', valign: Gtk.Align.CENTER});
        intervalRow.add_suffix(secondsLabel);
        intervalRow.activatable_widget = intervalInput;

        settings.connect('changed::interval-seconds', () => {
            if (!intervalInput.has_focus &&
                intervalInput.get_value() !== settings.get_int('interval-seconds')) {
                intervalInput.set_value(settings.get_int('interval-seconds'));
            }
        });
        group.add(intervalRow);

        page.add(group);
        window.add(page);
        window.set_default_size(560, 360);
    }
}
