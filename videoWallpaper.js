import Clutter from 'gi://Clutter';
import Gio from 'gi://Gio';
import GLib from 'gi://GLib';
import Meta from 'gi://Meta';

import * as Main from 'resource:///org/gnome/shell/ui/main.js';

export default class VideoWallpaper {
    constructor(onError) {
        this._onError = onError;
        this._players = [];
        this._file = null;
        this._layer = new Clutter.Actor({reactive: false});
        this._backgroundGroup = Main.layoutManager._backgroundGroup;
        this._backgroundGroup.add_child(this._layer);
        this._backgroundAddedId = this._backgroundGroup.connect('child-added', () => {
            this._backgroundGroup.set_child_above_sibling(this._layer, null);
        });
        this._windowCreatedId = global.display.connect('window-created', (_display, window) => {
            const player = this._findPlayerForWindow(window);
            if (player)
                window.set_type(Meta.WindowType.DESKTOP);
        });
        this._mapId = global.window_manager.connect('map', (_wm, actor) => {
            this._attachWindow(actor);
        });
        this._monitorsChangedId = Main.layoutManager.connect('monitors-changed', () => {
            this._restart();
        });
        this._sessionUpdatedId = Main.sessionMode.connect('updated', () => {
            this._restart();
        });
    }

    play(file) {
        this.stop();
        if (!GLib.find_program_in_path('mpv'))
            throw new Error('视频壁纸需要 mpv，请先安装 mpv。');

        this._file = file;
        this._restart();
    }

    stop() {
        this._file = null;
        this._stopPlayers();
    }

    destroy() {
        this.stop();
        global.display.disconnect(this._windowCreatedId);
        global.window_manager.disconnect(this._mapId);
        Main.layoutManager.disconnect(this._monitorsChangedId);
        Main.sessionMode.disconnect(this._sessionUpdatedId);
        this._backgroundGroup.disconnect(this._backgroundAddedId);
        this._layer.destroy();
    }

    _restart() {
        this._stopPlayers();
        if (!this._file || Main.sessionMode.isLocked || Main.sessionMode.isGreeter)
            return;

        try {
            for (const monitor of Main.layoutManager.monitors)
                this._startPlayer(monitor);
        } catch (error) {
            this._fail(error);
        }
    }

    _startPlayer(monitor) {
        const launcher = new Gio.SubprocessLauncher({
            flags: Gio.SubprocessFlags.STDOUT_SILENCE,
        });
        // Keep the subprocess associated with Mutter. Match windows by the
        // compositor-reported PID, since mpv may open another Wayland connection.
        const client = Meta.WaylandClient.new_subprocess(global.context, launcher, [
            'mpv', '--no-config', '--no-terminal', '--no-audio', '--no-osc',
            '--no-border', '--no-input-default-bindings', '--no-input-cursor',
            '--no-input-vo-keyboard', '--input-cursor-passthrough=yes',
            '--stop-screensaver=no', '--focus-on=never', '--loop-file=inf',
            '--hwdec=auto', '--panscan=1', '--vo=gpu', '--gpu-context=wayland',
            `--autofit=${monitor.width}x${monitor.height}`,
            '--', this._file.get_path(),
        ]);
        const process = client.get_subprocess();
        const player = {client, process, monitor, actor: null, startupId: 0};
        this._players.push(player);
        player.startupId = GLib.timeout_add_seconds(GLib.PRIORITY_DEFAULT, 15, () => {
            player.startupId = 0;
            this._fail(new Error('视频播放器未能创建背景窗口，请检查视频格式和 mpv。'));
            return GLib.SOURCE_REMOVE;
        });
        process.wait_async(null, (source, result) => {
            try {
                source.wait_finish(result);
                if (this._players.includes(player))
                    this._fail(new Error('视频播放器已退出，请检查视频文件和 mpv 解码支持。'));
            } catch (error) {
                if (this._players.includes(player))
                    this._fail(error);
            }
        });
    }

    _attachWindow(actor) {
        const window = actor.meta_window;
        const player = this._findPlayerForWindow(window);
        if (!player || player.actor)
            return;

        try {
            window.set_type(Meta.WindowType.DESKTOP);
            window.stick();
            const {x, y, width, height} = player.monitor;
            window.move_resize_frame(false, x, y, width, height);
            actor.get_parent()?.remove_child(actor);
            this._layer.add_child(actor);
            actor.set_position(x, y);
            actor.set_size(width, height);
            actor.reactive = false;
            player.actor = actor;
            actor.connect('destroy', () => {
                player.actor = null;
            });
            GLib.Source.remove(player.startupId);
            player.startupId = 0;
        } catch (error) {
            this._fail(error);
        }
    }

    _findPlayerForWindow(window) {
        const pid = window.get_pid();
        return this._players.find(player => player.client.owns_window(window) ||
            (pid > 0 && player.process.get_identifier() === String(pid)));
    }

    _stopPlayers() {
        const players = this._players;
        this._players = [];
        for (const player of players) {
            if (player.startupId)
                GLib.Source.remove(player.startupId);
            // Mutter owns window actors. Return them before removing our layer.
            if (player.actor?.get_parent() === this._layer) {
                this._layer.remove_child(player.actor);
                global.window_group.add_child(player.actor);
                player.actor.hide();
            }
            player.process.force_exit();
        }
    }

    _fail(error) {
        this.stop();
        this._onError(error);
    }
}
