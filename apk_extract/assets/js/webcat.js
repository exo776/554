(function () {
    if (window.webcat) return;
    var cbId = 0;
    var callbacks = {};

    function resolveCb(id, json) {
        var cb = callbacks[id];
        if (!cb) return;
        var r = json;
        if (typeof r === 'string') {
            try { r = JSON.parse(r); } catch (e) {
                delete callbacks[id];
                cb.reject(e);
                return;
            }
        }
        if (r && typeof r === 'object' && !('ok' in r)) {
            // 多帧进度协议：中间帧不结束回调
            if (r.progress && typeof cb.onProgress === 'function') {
                try { cb.onProgress(r.progress); } catch (ignored) {}
            }
            return;
        }
        delete callbacks[id];
        try {
            if (r && r.ok) cb.resolve(r);
            else cb.reject(new Error((r && r.error) || 'unknown error'));
        } catch (e) {
            cb.reject(e);
        }
    }

    function invoke(method, params, async) {
        if (!async) {
            try {
                var raw = window._webcat.callSync(JSON.stringify({ method: method, params: params || {} }));
                if (typeof raw === 'string') {
                    return JSON.parse(raw);
                }
                return raw;
            } catch (e) {
                return { ok: false, error: String((e && e.message) || e) };
            }
        }
        return new Promise(function (resolve, reject) {
            var id = 'c' + (++cbId);
            callbacks[id] = { resolve: resolve, reject: reject };
            try {
                window._webcat.callAsync(JSON.stringify({ method: method, params: params || {}, callbackId: id }));
            } catch (e) {
                delete callbacks[id];
                reject(e);
            }
        });
    }

    function buildNs(namespace, defs) {
        var ns = {};
        for (var key in defs) {
            (function (k, def) {
                ns[k] = function () {
                    var args = Array.prototype.slice.call(arguments);
                    var params = {};
                    for (var i = 0; i < def.params.length && i < args.length; i++) {
                        params[def.params[i]] = args[i];
                    }
                    return invoke(namespace + '.' + k, params, def.async);
                };
            })(key, defs[key]);
        }
        return ns;
    }

    // 支持多帧进度回调的异步调用
    function invokeP(method, params, onProgress) {
        return new Promise(function (resolve, reject) {
            var id = 'c' + (++cbId);
            callbacks[id] = { resolve: resolve, reject: reject, onProgress: onProgress || null };
            try {
                window._webcat.callAsync(JSON.stringify({ method: method, params: params || {}, callbackId: id }));
            } catch (e) {
                delete callbacks[id];
                reject(e);
            }
        });
    }

    window.webcat = {
        fs: buildNs('fs', {
            readFile:   { params: ['path', 'encoding'], async: true },
            writeFile:  { params: ['path', 'content', 'encoding'], async: true },
            list:       { params: ['dir'], async: true },
            delete:     { params: ['path'], async: true },
            mkdir:      { params: ['dir'], async: false },
            exists:     { params: ['path'], async: false },
            stat:       { params: ['path'], async: false },
            readAsset:  { params: ['path'], async: true },
            openFile:   { params: ['path'], async: false },
            zip:        { params: ['source', 'targetZip'], async: true },
            unzip:      { params: ['zipPath', 'outDir'], async: true },
            move:       { params: ['source', 'target'], async: true },
            copy:       { params: ['source', 'target'], async: true }
        }),
        ext: buildNs('ext', {
            isFullAccess:    { params: [], async: false },
            requestFullAccess: { params: [], async: false },
            pickDirectory:   { params: [], async: true },
            revoke:          { params: ['handle'], async: false },
            list:            { params: ['target', 'path'], async: true },
            readFile:        { params: ['target', 'path', 'encoding'], async: true },
            writeFile:       { params: ['target', 'path', 'content', 'encoding'], async: true },
            delete:          { params: ['target', 'path'], async: true },
            mkdir:           { params: ['target', 'path'], async: false },
            exists:          { params: ['target', 'path'], async: false },
            stat:            { params: ['target', 'path'], async: false },
            openFile:        { params: ['target', 'path'], async: false },
            zip:             { params: ['target', 'source', 'targetZip'], async: true },
            unzip:           { params: ['target', 'zipPath', 'outDir'], async: true },
            move:            { params: ['target', 'source', 'dst'], async: true },
            copy:            { params: ['target', 'source', 'dst'], async: true }
        }),
        clipboard: buildNs('clipboard', {
            get: { params: [], async: false },
            set: { params: ['text'], async: false }
        }),
        app: buildNs('app', {
            info:    { params: [], async: false },
            quit:    { params: [], async: false },
            openFile: { params: ['source', 'path'], async: false },
            install: { params: ['source', 'path'], async: false },
            openAppSettings: { params: [], async: false },
            isInstalled: { params: ['packageName'], async: false },
            listApps: { params: [], async: true },
            isIgnoringBatteryOptimizations: { params: [], async: false },
            requestIgnoreBatteryOptimizations: { params: [], async: true }
        }),
        sys: buildNs('sys', {
            info: { params: [], async: false },
            network: { params: [], async: false },
            battery: { params: [], async: false }
        }),
        permission: buildNs('permission', {
            check:   { params: ['perms'], async: false },
            request: { params: ['perms'], async: true }
        }),
        ui: buildNs('ui', {
            toast: { params: ['msg', 'long'], async: false },
            vibrate: { params: ['ms'], async: false }
        }),
        qq: buildNs('qq', {
            openProfile: { params: ['qq'], async: false },
            openGroup:   { params: ['qq'], async: false }
        }),
        browser: buildNs('browser', {
            open: { params: ['url'], async: false }
        }),
        contacts: buildNs('contacts', {
            list: { params: [], async: true }
        }),
        location: buildNs('location', {
            get: { params: [], async: true }
        }),
        download: buildNs('download', {
            download: { params: ['url', 'source', 'path'], async: true }
        }),
        media: buildNs('media', {
            saveImage:   { params: ['name', 'data', 'path'], async: true },
            saveToDownload: { params: ['name', 'data', 'path'], async: true },
            save:        { params: ['name', 'data', 'path'], async: true },
            pickImage:   { params: ['format', 'maxBytes'], async: true },
            pickFile:    { params: ['mime', 'format', 'maxBytes'], async: true }
        }),
        camera: buildNs('camera', {
            takePhoto: { params: ['save'], async: true }
        }),
        share: buildNs('share', {
            text: { params: ['text', 'title'], async: false },
            file: { params: ['source', 'path', 'mime'], async: false }
        }),
        screen: buildNs('screen', {
            keepOn: { params: ['on'], async: false },
            setOrientation: { params: ['mode'], async: false },
            blockCapture: { params: [], async: false },
            unblockCapture: { params: [], async: false }
        }),
        statusBar: buildNs('statusBar', {
            setColor:    { params: ['color', 'darkIcon'], async: false },
            setDarkIcon: { params: ['darkIcon'], async: false },
            hide:        { params: [], async: false },
            show:        { params: [], async: false },
            setAdaptive: { params: ['enabled'], async: false },
            setOverlay:  { params: ['enabled'], async: false },
            height:      { params: [], async: false }
        }),
        phone: buildNs('phone', {
            dial: { params: ['number'], async: false },
            sms:  { params: ['number', 'text'], async: false }
        }),
        flash: buildNs('flash', {
            has:    { params: [], async: false },
            state:  { params: [], async: false },
            on:     { params: [], async: false },
            off:    { params: [], async: false },
            toggle: { params: [], async: false }
        }),
        brightness: buildNs('brightness', {
            get: { params: [], async: false },
            set: { params: ['value'], async: false }
        }),
        shizuku: buildNs('shizuku', {
            isSupported: { params: [], async: false },
            isAvailable: { params: [], async: false },
            hasPermission: { params: [], async: false },
            requestPermission: { params: [], async: true },
            openManager: { params: [], async: true },
            info: { params: [], async: false },
            exec: { params: ['command', 'options'], async: true }
        }),
        accessibility: buildNs('accessibility', {
            isSupported: { params: [], async: false },
            isEnabled: { params: [], async: false },
            openSettings: { params: [], async: false },
            info: { params: [], async: false },
            windows: { params: [], async: true },
            currentApp: { params: [], async: true },
            dump: { params: ['options'], async: true },
            find: { params: ['selector', 'options'], async: true },
            node: { params: ['nodeId'], async: true },
            exists: { params: ['selector', 'options'], async: true },
            click: { params: ['target', 'options'], async: true },
            longClick: { params: ['target', 'options'], async: true },
            setText: { params: ['target', 'text', 'options'], async: true },
            scroll: { params: ['target', 'direction', 'options'], async: true },
            global: { params: ['action'], async: true },
            gesture: { params: ['points', 'durationMs'], async: true },
            waitFor: { params: ['selector', 'options'], async: true },
            waitGone: { params: ['selector', 'options'], async: true },
            screenshot: { params: ['options'], async: true },
            startEvents: { params: ['options'], async: false },
            stopEvents: { params: [], async: false }
        })
    };
    window.webcat._resolve = resolveCb;

    // 原生 -> JS 事件订阅（webcat.on / off / _emit）
    var eventHandlers = {};
    window.webcat.on = function (event, handler) {
        if (typeof event !== 'string' || typeof handler !== 'function') {
            return function () {};
        }
        (eventHandlers[event] || (eventHandlers[event] = [])).push(handler);
        return function () { window.webcat.off(event, handler); };
    };
    window.webcat.off = function (event, handler) {
        var list = eventHandlers[event];
        if (!list) return;
        if (!handler) { delete eventHandlers[event]; return; }
        for (var i = list.length - 1; i >= 0; i--) {
            if (list[i] === handler) list.splice(i, 1);
        }
    };
    window.webcat._emit = function (event, data) {
        var list = eventHandlers[event];
        if (!list || !list.length) return;
        var copy = list.slice();
        for (var i = 0; i < copy.length; i++) {
            try { copy[i](data); } catch (e) {}
        }
    };

    // 增强：对象参数 + 进度回调
    (function () {
        var app = window.webcat.app;
        app.launchPackage = function (packageName) {
            return invoke('app.launchPackage', { packageName: packageName }, false);
        };
        app.openUri = function (uri) {
            return invoke('app.openUri', { uri: uri }, false);
        };

        var dl = window.webcat.download;
        dl.stream = function (opts) {
            var onProgress = (opts && typeof opts.onProgress === 'function') ? opts.onProgress : null;
            var p = {};
            for (var k in (opts || {})) {
                if (k !== 'onProgress') p[k] = opts[k];
            }
            return invokeP('download.stream', p, onProgress);
        };

        window.webcat.audio = {
            isSupported: function () { return invoke('audio.isSupported', {}, false); },
            play: function (opts) { return invoke('audio.play', opts || {}, true); },
            stop: function () { return invoke('audio.stop', {}, true); },
            pause: function () { return invoke('audio.pause', {}, true); },
            resume: function () { return invoke('audio.resume', {}, true); },
            setVolume: function (volume) { return invoke('audio.setVolume', { volume: volume }, true); },
            seek: function (position) { return invoke('audio.seek', { position: position }, true); }
        };

        window.webcat.tts = {
            // 是否有可用的系统语音引擎（同步）
            isSupported: function () { return invoke('tts.isSupported', {}, false); },
            // 朗读文本，options: {lang?, rate?, pitch?, volume?, queue?}（异步，朗读结束 resolve）
            speak: function (text, options) {
                var p = {};
                if (text && typeof text === 'object') {
                    for (var k0 in text) { if (k0 !== 'text') p[k0] = text[k0]; }
                    p.text = text.text;
                } else {
                    for (var k in (options || {})) { if (k !== 'text') p[k] = options[k]; }
                    p.text = text;
                }
                return invoke('tts.speak', p, true);
            },
            stop: function () { return invoke('tts.stop', {}, true); },
            pause: function () { return invoke('tts.pause', {}, true); },
            resume: function () { return invoke('tts.resume', {}, true); }
        };

        window.webcat.record = {
            state: function () { return invoke('record.state', {}, false); },
            // 开始采集：opts.mode='stream'|'record'|'both'（默认 record 兼容旧行为）
            // format='m4a'|'amr'|'wav'|'pcm'；sampleRate/channels/bitsPerSample/chunkMs/
            // amplitudeIntervalMs/source/path/aec/ns/agc
            start: function (opts) {
                return invoke('record.start', opts || {}, true).then(function (r) {
                    if (r && ((r.denied && r.denied.length) || (r.undeclared && r.undeclared.length))) {
                        throw new Error((r.undeclared && r.undeclared.length)
                            ? '录音权限未打包声明（打包时勾选“录音/麦克风”）' : '录音权限被拒绝');
                    }
                    return r;
                });
            },
            stop: function () { return invoke('record.stop', {}, true); },
            cancel: function () { return invoke('record.cancel', {}, true); },
            pause: function () { return invoke('record.pause', {}, true); },
            resume: function () { return invoke('record.resume', {}, true); },
            // 当前振幅/分贝（同步）：{amplitude, db}
            amplitude: function () { return invoke('record.amplitude', {}, false); },
            // 可用输入源（同步）：{sources:[...]}
            sources: function () { return invoke('record.sources', {}, false); }
        };

        window.webcat.scan = {
            scan: function (opts) {
                return invoke('scan.scan', opts || {}, true).then(function (r) {
                    if (r && ((r.denied && r.denied.length) || (r.undeclared && r.undeclared.length))) {
                        throw new Error((r.undeclared && r.undeclared.length)
                            ? '扫码需打包时勾选“相机”权限' : '相机权限被拒绝');
                    }
                    return r;
                });
            },
            decodeImage: function (opts) { return invoke('scan.decodeImage', opts || {}, true); },
            generate: function (text, size) { return invoke('scan.generate', { text: text, size: size }, false); }
        };

        window.webcat.page = {
            open: function (opts) { return invoke('page.open', opts || {}, false); },
            params: function () { return invoke('page.params', {}, false); },
            end: function () { return invoke('page.end', {}, false); }
        };

        window.webcat.store = {
            set: function (key, value) { return invoke('store.set', { key: key, value: value }, false); },
            get: function (key) { return invoke('store.get', { key: key }, false); },
            remove: function (key) { return invoke('store.remove', { key: key }, false); },
            keys: function () { return invoke('store.keys', {}, false); }
        };

        window.webcat.network = {
            request: function (opts) {
                return invoke('network.request', opts || {}, true);
            },
            upload: function (opts) {
                var onProgress = (opts && typeof opts.onProgress === 'function') ? opts.onProgress : null;
                var p = {};
                for (var k in (opts || {})) {
                    if (k !== 'onProgress') p[k] = opts[k];
                }
                return invokeP('network.upload', p, onProgress);
            }
        };

        window.webcat.ir = {
            // 是否有红外发射器（同步，返回 boolean）
            has: function () {
                var r = invoke('ir.has', {}, false);
                return !!(r && r.ok && r.value);
            },
            // 发射红外：frequency(Hz) + pattern(微秒数组，亮/灭交替)
            send: function (frequency, pattern) {
                return invoke('ir.send', { frequency: frequency, pattern: pattern }, true);
            }
        };

        window.webcat.volume = {
            // 读取音量：stream 可选（music/ring/notification/alarm/voice/system/call），默认 music
            get: function (stream) {
                return invoke('volume.get', stream ? { stream: stream } : {}, false);
            },
            // 设绝对档位：set(level) 或 set({stream, level}) 或 set(level, stream)
            set: function (a, b) {
                var p = {};
                if (a && typeof a === 'object') { p = a; }
                else { p.level = a; if (b) p.stream = b; }
                return invoke('volume.set', p, false);
            },
            up: function (step, stream) {
                var p = { step: step };
                if (stream) p.stream = stream;
                return invoke('volume.up', p, false);
            },
            down: function (step, stream) {
                var p = { step: step };
                if (stream) p.stream = stream;
                return invoke('volume.down', p, false);
            },
            getMax: function (stream) {
                return invoke('volume.getMax', stream ? { stream: stream } : {}, false);
            },
            // 媒体流是否静音
            isMuted: function () {
                return invoke('volume.isMuted', {}, false);
            },
            setMuted: function (muted) {
                return invoke('volume.setMuted', { muted: !!muted }, false);
            }
        };

        window.webcat.biometric = {
            // 是否可用（同步，返回 {ok, available, reason}）
            isAvailable: function () {
                return invoke('biometric.isAvailable', {}, false);
            },
            // 认证 {title?, subtitle?, description?, negativeText?, cancelable?, allowDeviceCredential?}（异步）
            authenticate: function (opts) {
                return invoke('biometric.authenticate', opts || {}, true);
            },
            // 取消当前认证框（同步）
            cancel: function () {
                return invoke('biometric.cancel', {}, false);
            }
        };

        var media = window.webcat.media;
        // 相册/文件多选：{format?,maxBytes?,limit?}（异步，返回 files 数组）
        media.pickImages = function (opts) { return invoke('media.pickImages', opts || {}, true); };
        media.pickVideos = function (opts) { return invoke('media.pickVideos', opts || {}, true); };
        // 保存视频到 Movies（异步）
        media.saveVideo = function (name, data, path) {
            return invoke('media.saveVideo', { name: name, data: data, path: path }, true);
        };
        // 全屏播放视频 {url?/source,path?,title?,live?,orientation?:'auto'|'landscape'|'portrait'|'sensor'}（同步）
        media.playVideo = function (opts) { return invoke('media.playVideo', opts || {}, false); };

        window.webcat.image = {
            // 读取图片信息：{data?/source,path?} -> {width,height,size,format}
            info: function (opts) { return invoke('image.info', opts || {}, true); },
            // 压缩：{...,format:'jpeg'|'png'|'webp',quality:0-100,maxWidth?,maxHeight?,output?,name?,path?}
            compress: function (opts) { return invoke('image.compress', opts || {}, true); },
            // 缩放：{...,width?,height?,keepRatio?=true,...}
            resize: function (opts) { return invoke('image.resize', opts || {}, true); },
            // 裁剪：{...,x,y,width,height,...}
            crop: function (opts) { return invoke('image.crop', opts || {}, true); },
            // 旋转：{...,degrees,...}
            rotate: function (opts) { return invoke('image.rotate', opts || {}, true); },
            // 翻转：{...,horizontal?,vertical?,...}
            flip: function (opts) { return invoke('image.flip', opts || {}, true); }
        };

        window.webcat.sensor = {
            // 是否有该传感器（同步）
            has: function (type) { return invoke('sensor.has', { type: type }, false); },
            // 读取一次（异步）：{type} -> {values,accuracy,ts}
            get: function (type) { return invoke('sensor.get', { type: type }, true); },
            // 持续监听（异步流）：type, {rate?'normal'|'ui'|'game'|'fastest', limit?}, onProgress
            watch: function (type, opts, onProgress) {
                opts = opts || {};
                var p = { type: type };
                for (var k in opts) { if (k !== 'onProgress') p[k] = opts[k]; }
                var cb = (typeof onProgress === 'function') ? onProgress
                    : (typeof opts.onProgress === 'function' ? opts.onProgress : null);
                return invokeP('sensor.watch', p, cb);
            },
            // 停止监听（同步）
            unwatch: function (type) { return invoke('sensor.unwatch', { type: type }, false); }
        };

        window.webcat.notify = {
            // 设备/系统是否支持且未关闭通知（同步）
            isSupported: function () { return invoke('notify.isSupported', {}, false); },
            // 通知权限状态（同步）：{ok, granted, undeclared}
            hasPermission: function () { return invoke('notify.hasPermission', {}, false); },
            // 申请 Android 13+ 通知权限（异步；13 以下直接返回 granted）
            requestPermission: function () {
                return invoke('notify.requestPermission', {}, true);
            },
            channel: {
                create: function (opts) { return invoke('notify.channelCreate', opts || {}, false); },
                delete: function (id) { return invoke('notify.channelDelete', { id: id }, false); },
                list: function () { return invoke('notify.channelList', {}, false); }
            },
            // 展示/更新通知（异步），opts 见 docs/webcat-api.md
            show: function (opts) { return invoke('notify.show', opts || {}, true); },
            update: function (id, opts) {
                var p = {};
                for (var k in (opts || {})) { p[k] = opts[k]; }
                p.id = id;
                return invoke('notify.update', p, true);
            },
            cancel: function (id) { return invoke('notify.cancel', { id: id }, false); },
            cancelAll: function () { return invoke('notify.cancelAll', {}, false); },
            active: function () { return invoke('notify.active', {}, false); },
            get: function (id) { return invoke('notify.get', { id: id }, false); }
        };

        window.webcat.float = {
            // 设备是否支持悬浮窗 + 是否已授权（同步）
            isSupported: function () { return invoke('float.isSupported', {}, false); },
            hasPermission: function () { return invoke('float.hasPermission', {}, false); },
            // 跳系统设置开启悬浮窗权限（同步）
            requestPermission: function () { return invoke('float.requestPermission', {}, false); },
            // 打开悬浮窗/悬浮球（异步）：mode='window'|'bubble'
            open: function (opts) { return invoke('float.open', opts || {}, true); },
            close: function (id) { return invoke('float.close', id ? { id: id } : {}, false); },
            closeAll: function () { return invoke('float.closeAll', {}, false); },
            update: function (id, opts) {
                var p = {};
                for (var k in (opts || {})) { p[k] = opts[k]; }
                p.id = id;
                return invoke('float.update', p, false);
            },
            focus: function (id) { return invoke('float.focus', { id: id }, false); },
            list: function () { return invoke('float.list', {}, false); },
            get: function (id) { return invoke('float.get', { id: id }, false); },
            // 向指定悬浮窗发消息 / 广播
            post: function (id, data) { return invoke('float.post', { id: id, data: data }, false); },
            broadcast: function (data) { return invoke('float.broadcast', { data: data }, false); },
            // 悬浮窗内关闭自身（同步）
            closeSelf: function () { return invoke('float.closeSelf', {}, false); },
            // 悬浮窗内向宿主页发消息（宿主 webcat.on('float.hostMessage', ...) 接收）
            postToHost: function (data) { return invoke('float.postToHost', { data: data }, false); },
            // 触摸穿透：true=整窗可触摸(block)；false=整窗穿透(through)
            setTouchable: function (id, touchable) { return invoke('float.setTouchable', { id: id, touchable: !!touchable }, false); },
            // 设置命中矩形（归一化 0~1，相对窗口内容区；支持 [{x,y,w,h}]）；null 清除
            setHitRegion: function (id, rects) { return invoke('float.setHitRegion', { id: id, rects: rects || null }, false); },
            // 用页面元素选择器自动取包围盒作为命中区（进入 region 穿透模式）
            setHitSelector: function (id, selector) { return invoke('float.setHitSelector', { id: id, selector: selector }, false); },
            // 形状变化后同步一次命中框（selector 可省略，用已记录的）
            syncHit: function (id, selector) { return invoke('float.syncHit', { id: id, selector: selector }, false); },
            // 监听元素尺寸变化自动同步命中框（适合 width/height 动画）
            watchHit: function (id, selector) { return invoke('float.watchHit', { id: id, selector: selector }, false); },
            unwatchHit: function (id) { return invoke('float.unwatchHit', { id: id }, false); },
            // 位置/靠边/朝向快照：{x,y,width,height,screenWidth,screenHeight,orientation,edge,dist}
            getPosition: function (id) { return invoke('float.getPosition', { id: id }, false); },
            // 屏幕尺寸/朝向/安全区：{width,height,orientation,density,insets}
            screen: function () { return invoke('float.screen', {}, false); },
            // 页内自绘拖动结束后调用：限制屏内并按 snap 配置吸附，回传 move/snap
            snapToEdge: function (id) { return invoke('float.snapToEdge', { id: id }, false); }
        };

        // 屏幕/音频采集：录屏（可含媒体音/麦克风/混音）、内录、截图、低帧率预览
        window.webcat.capture = {
            isSupported: function () { return invoke('capture.isSupported', {}, false); },
            hasPermission: function () { return invoke('capture.hasPermission', {}, false); },
            // 申请屏幕/音频捕获授权（异步）
            request: function () { return invoke('capture.request', {}, true); },
            state: function () { return invoke('capture.state', {}, false); },
            // 录屏：{audioSource:'none'|'media'|'mic'|'both', audioMode?, muxAudio?, path?, dir?, source?, preview?{fps,scale,quality}, ...}
            startScreen: function (opts) { return invoke('capture.startScreen', opts || {}, true); },
            // 纯音频：{audioSource:'media'|'mic'|'both', mode:'record'|'stream'|'both', path?, dir?, source?, ...}
            startAudio: function (opts) { return invoke('capture.startAudio', opts || {}, true); },
            // 只识别二维码/条码：{intervalMs?,region?{x,y,w,h},formats?,stopOnFirst?,emitFrames?,scale?} -> 事件 capture.code
            startCode: function (opts) { return invoke('capture.startCode', opts || {}, true); },
            // 截图：{format:'png'|'jpeg', quality?, path?, dir?, source?}
            screenshot: function (opts) { return invoke('capture.screenshot', opts || {}, true); },
            // 纯预览帧：{fps?, scale?, quality?} -> 事件 capture.frame
            startPreview: function (opts) { return invoke('capture.startPreview', opts || {}, true); },
            stop: function () { return invoke('capture.stop', {}, false); },
            cancel: function () { return invoke('capture.cancel', {}, false); }
        };

        window.webcat.service = {
            // 启动/更新/停止通用前台服务（保活；需打包勾选「前台服务」）
            start: function (opts) { return invoke('service.start', opts || {}, true); },
            update: function (opts) { return invoke('service.update', opts || {}, true); },
            stop: function () { return invoke('service.stop', {}, true); },
            isRunning: function () { return invoke('service.isRunning', {}, false); }
        };

        window.webcat.mediaSession = {
            isSupported: function () { return invoke('media.isSupported', {}, false); },
            // 创建会话并启动前台服务（异步）
            create: function (opts) { return invoke('media.create', opts || {}, true); },
            // 设置播放队列并可选自动播放（异步）
            setQueue: function (opts) { return invoke('media.setQueue', opts || {}, true); },
            play: function () { return invoke('media.play', {}, false); },
            pause: function () { return invoke('media.pause', {}, false); },
            stop: function () { return invoke('media.stop', {}, false); },
            next: function () { return invoke('media.next', {}, false); },
            prev: function () { return invoke('media.prev', {}, false); },
            seekTo: function (position) { return invoke('media.seekTo', { position: position }, false); },
            setRepeat: function (mode) { return invoke('media.setRepeat', { mode: mode }, false); },
            setShuffle: function (enabled) { return invoke('media.setShuffle', { enabled: !!enabled }, false); },
            setVolume: function (volume) { return invoke('media.setVolume', { volume: volume }, false); },
            updateMetadata: function (opts) { return invoke('media.updateMetadata', opts || {}, false); },
            getState: function () { return invoke('media.getState', {}, false); },
            destroy: function () { return invoke('media.destroy', {}, false); },
            // 队列：查询 / 增删 / 移动 / 跳转 / 清空
            getQueue: function () { return invoke('media.getQueue', {}, false); },
            add: function (item, index) { return invoke('media.add', { item: item, index: index }, true); },
            remove: function (index) { return invoke('media.remove', { index: index }, false); },
            move: function (from, to) { return invoke('media.move', { from: from, to: to }, false); },
            jumpTo: function (index, autoPlay) { return invoke('media.jumpTo', { index: index, autoPlay: autoPlay }, false); },
            clear: function () { return invoke('media.clear', {}, false); },
            // 当前进度快照（同步）：{position,duration,index,state,playing}
            getPosition: function () { return invoke('media.getPosition', {}, false); },
            // 进度订阅（异步流）：interval(ms, 默认500), onProgress({position,duration,index,state,playing})
            watchPosition: function (interval, onProgress) {
                var cb = (typeof onProgress === 'function') ? onProgress
                    : (typeof interval === 'function' ? interval : null);
                var p = {};
                if (typeof interval === 'number') { p.interval = interval; }
                return invokeP('media.watchPosition', p, cb);
            },
            unwatchPosition: function () { return invoke('media.unwatchPosition', {}, false); }
        };

        window.webcat.socket = {
            // 局域网 WebSocket 服务端（异步）：{port?, token?} -> {listening,port,addresses,clients}
            start: function (opts) { return invoke('socket.start', opts || {}, true); },
            stop: function () { return invoke('socket.stop', {}, true); },
            // 状态（同步）：{listening,port,addresses,clients,client}
            status: function () { return invoke('socket.status', {}, false); },
            // 广播 / 指定连接发送（同步）：{sent}
            broadcast: function (data) { return invoke('socket.broadcast', { data: data }, false); },
            send: function (id, data) { return invoke('socket.send', { id: id, data: data }, false); },
            clients: function () { var s = invoke('socket.status', {}, false); return (s && s.clients) || []; },
            // 作为客户端连接其他设备（异步）
            connect: function (url, token) { return invoke('socket.connect', { url: url, token: token }, true); },
            disconnect: function () { return invoke('socket.disconnect', {}, true); },
            clientSend: function (data) { return invoke('socket.clientSend', { data: data }, true); },
            // 文件传输（异步）：服务端发送 {id?|'*', source, path, name?, chunkSize?}
            sendFile: function (opts) { return invoke('socket.sendFile', opts || {}, true); },
            // 文件传输（异步）：客户端发给服务端
            clientSendFile: function (opts) { return invoke('socket.clientSendFile', opts || {}, true); },
            // 取消传输（同步）
            cancelFile: function (fid) { return invoke('socket.cancelFile', { fid: fid }, true); }
        };
    })();
})();
