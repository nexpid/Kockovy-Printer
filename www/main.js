
`
Cat-Printer: Web Frontend
Use together with 'index.html'

Copyright © 2021-2023 NaitLee Soft. All rights reserved.

License GPL-3.0-or-later: https://www.gnu.org/licenses/gpl-3.0.html
`;

'use strict';

/**
 * In order to debug on a phone, we load vConsole
 * https://www.npmjs.com/package/vconsole
 * Double-tap notice bar to activate
 */
function debug() {
    const script = document.createElement('script');
    script.src = 'vconsole.js';
    document.body.appendChild(script);
    script.addEventListener('load', () => new window.VConsole());
}
document.getElementById('notice').addEventListener('dblclick', debug);

var hidden_area = document.getElementById('hidden');

const hint = (function() {
    let hints;
    const callback = (event) => {
        event.stopPropagation();
        event.currentTarget.classList.remove('hint');
        event.currentTarget.removeEventListener('click', callback);
    }
    return function(selector) {
        if (hints)
            hints.forEach(element => element.classList.remove('hint'));
        hints = typeof selector === 'string' ? document.querySelectorAll(selector) : selector;
        hints.forEach(element => {
            element.classList.add('hint');
            element.addEventListener('click', callback);
        });
    }
})();

document.querySelectorAll('*[data-once]').forEach(e => e.addEventListener('click', () => e.remove()));

const Notice = (function() {
    const notice = document.getElementById('notice');
    let last_span;
    function put(message, things, class_name) {
        let text = i18n(message, things) || message;
        if (last_span) last_span.remove();
        let span = document.createElement('span');
        span.innerText = text;
        span.setAttribute('data-i18n', message);
        span.classList.add(class_name);
        notice.appendChild(span);
        last_span = span;
    }
    return {
        note: (message, things) => put(message, things, 'note'),
        wait: (message, things) => put(message, things, 'wait'),
        warn: (message, things) => put(message, things, 'warn'),
        error: (message, things) => put(message, things, 'error')
    }
})();

const Hider = (function() {
    const manipulator = {
        hide: (name) => document.querySelectorAll(`[data-hide-as="${name}"]`).forEach(e => e.classList.add('hard-hidden')),
        show: (name) => document.querySelectorAll(`[data-hide-as="${name}"]`).forEach(e => e.classList.remove('hard-hidden')),
    };
    document.querySelectorAll('[data-hide-as]').forEach(e => e.classList.add('hard-hidden'));
    document.querySelectorAll('[data-show]').forEach(e => e.addEventListener('click',
        () => manipulator.show(e.getAttribute('data-show'))));
    return manipulator;
})();

const Dialog = (function() {
    const dialog = document.getElementById('dialog');
    const dialog_content = document.getElementById('dialog-content');
    const dialog_choices = document.getElementById('dialog-choices');
    const dialog_input = document.getElementById('dialog-input');
    let last_choices;
    function clean_up() {
        if (last_choices)
            for (let choice of last_choices)
                choice.remove();
        // elements
        for (let element of dialog_content.children)
            hidden_area.appendChild(element);
        // text nodes
        for (let node of dialog_content.childNodes)
            node.remove();
    }
    function show(argument, as_string = false) {
        dialog.classList.remove('hidden');
        if (as_string)
            dialog_content.innerText = argument;
        else
            dialog_content.appendChild(document.querySelector(argument));
    }
    function apply_callback(callback, have_input = false, ... choices) {
        last_choices = [];
        dialog_input.value = '';
        dialog_input.style.display = have_input ? 'unset' : 'none';
        const keys = 'nm,.';
        let index = 0;
        for (let choice of choices) {
            let button = document.createElement('button');
            button.setAttribute('data-i18n', choice);
            button.setAttribute('data-key', keys[index++]);
            button.innerText = i18n(choice);
            if (!have_input)
                button.addEventListener('click', () => dialog_input.value = choice);
            dialog_choices.appendChild(button);
            last_choices.push(button);
        }
        hint([last_choices[0]]);
        return new Promise(resolve => {
            last_choices[0].addEventListener('click', () => {
                dialog.classList.add('hidden');
                if (callback) resolve(callback(dialog_input.value));
            });
            if (last_choices.length > 1)
                last_choices[1].addEventListener('click', () => {
                    dialog.classList.add('hidden');
                    if (callback) resolve(callback(null));
                });
        });
    }
    return {
        alert: function(selector, callback, as_string = false) {
            clean_up();
            let promise = apply_callback(callback, false, 'ok');
            show(selector, as_string);
            return promise;
        },
        confirm: function(selector, callback, as_string = false) {
            clean_up();
            let promise = apply_callback(callback, false, 'yes', 'no');
            show(selector, as_string);
            return promise;
        },
        prompt: function(selector, callback, as_string = false) {
            clean_up();
            let promise = apply_callback(callback, true, 'ok', 'cancel');
            show(selector, as_string);
            return promise;
        }
    }
})();

class _ErrorHandler {
    // TODO make better
    recordElement;
    constructor() {
        this.recordElement = document.getElementById('error-record');
    }
    /**
     * @param {Error} error
     * @param {string} output
     */
    report(error, output) {
        Notice.error('error-happened-please-check-error-message');
        let div = document.createElement('div');
        div.innerText = (error.stack || (error.name + ': ' + error.message)) + '\n' + output;
        this.recordElement.appendChild(div);
        document.querySelector('button[data-panel="panel-error"]').classList.remove('hidden');
        document.querySelector('button[data-panel="panel-settings"]').click();
        hint('button[data-panel="panel-error"]');
    }
}

const ErrorHandler = new _ErrorHandler();

/**
 * Call server API
 * @param {string} path API entry, as a path
 * @param {any} body JSON to send
 * @param {(response: Response) => Promise<any>} errorPreHandler
 * An async function for handling the problem where `response.ok` is false.
 * Omit or use `return Promise.reject()` to do final failure, or return something else to circumstance
 */
async function callApi(path, body, errorPreHandler) {
    body = body || {};
    return await fetch(path, {
        method: 'POST',
        body: JSON.stringify(body)
    }).then(async (response) => {
        if (response.ok) return response.json()
        else {
            const response_clone = response.clone();
            try {
                if (errorPreHandler) return await errorPreHandler(response_clone);
                else throw new Error('API Failure');
            } catch (error) {
                ErrorHandler.report(
                    error,
                    JSON.stringify(await response_clone.json(), undefined, 4)
                )
                return Promise.reject('API Failure');
            }
        }
    });
}

const Ev = (function() {
    /** @type {Record<string, NodeListOf<HTMLElement>>} */
    let map = {};
    return {
        /**
         * Attach event & callback to elements selected by selector.
         * @param {string} selector
         * @param {string} type
         * @param {(event?: Event) => void} callback
         * @param {any} thisArg
         */
        put: function(selector, type, callback, thisArg) {
            let elements = document.querySelectorAll(selector);
            map[selector] = elements;
            for (let e of elements) {
                e.addEventListener(type, function(event) {
                    event.stopPropagation();
                    event.cancelBubble = true;
                    callback.call(thisArg || e, event);
                });
                if (e.hasAttribute('data-default') || e.checked) {
                    e.dispatchEvent(new Event(type));
                }
            }
        },
        /**
         * Dispatch event to elements that are selected before with the same selector.
         * Optionally set a value.
         * @param {string} selector
         * @param {string} type
         * @param {{
         *  event?: Event,
         *  value?: string | number | boolean
         * }} args
         */
        dispatch: function(selector, type, { event, value } = {}) {
            if (map[selector] === undefined) return;
            for (let e of map[selector]) {
                if (value !== undefined)
                    switch (e.type) {
                        case 'checkbox':
                            if (e.checked === !value) e.click();
                            break;
                        case 'radio':
                            if (e.value === value) e.click();
                            break;
                        case 'text':
                        case 'number':
                        case 'range':
                            e.value = value;
                            break;
                        default:
                            if (e.value === value) e.click();
                    }
                else e.dispatchEvent(event || new Event(type));
            }
        }
    };
})();

/**
 * Open a panel
 * @type {(id: string) => void}
 */
const Panel = (function() {
    let panels = document.querySelectorAll('.panel');
    let buttons = document.querySelectorAll('*[data-panel]');
    let map = {};
    for (let panel of panels) {
        let panelButtons = document.querySelectorAll(`*[data-panel="${panel.id}"]`);
        if (!panelButtons.length) continue;
        panelButtons.forEach(button => {
            button.addEventListener('click', event => {
                event.stopPropagation();
                panels.forEach(p => p.classList.remove('active'));
                buttons.forEach(b => b.classList.remove('active'));
                panel.classList.add('active');
                button.classList.add('active');
            });
        });
        map[panel.id] = panelButtons[0];
        if (panel.hasAttribute('data-default')) panelButtons[0].click();
    }
    return id => map[id]?.click();
})();

/**
 * Class to control Printing Canvas (manipulate, preview etc.)
 * "Brightness" is historically "Threshold", while the later is kept in code
 */
class CanvasController {
    /** @type {HTMLCanvasElement} */
    preview;
    /** @type {HTMLCanvasElement} */
    canvas;
    /** @type {HTMLElement} */
    canvasGroup;
    imageUrl;
    /** @type {HTMLImageElement | null} */
    sourceImage;
    isImageNew;
    // this costs most of the effort. cache it
    /** @type {Uint8ClampedArray} */
    grayscaleCache;
    algorithm;
    textFont;
    textSize;
    textArea;
    transparentAsWhite;
    previewPbm;
    transform;
    _renderRaf;
    _previewRaf;
    #height;
    #threshold;
    #energy;
    static defaultHeight = 384;
    static defaultThreshold = 86;
    static defaultTransform() {
        return {
            angle: 0,
            flipH: false,
            flipV: false,
            scaleX: 100,
            scaleY: 100,
            lockAspect: false,
            alignX: 'center',
            offsetX: 0,
            offsetY: 0,
            contrast: 0,
            invert: false
        };
    }
    get threshold() {
        return this.#threshold;
    }
    set threshold(value) {
        this.#threshold = value;
        const input = document.querySelector('[name="threshold"]');
        if (input && parseInt(input.value) !== Math.round(value)) {
            input.value = Math.round(value);
        }
        this.updateSliderOutput('threshold', Math.round(value));
    }
    get energy() {
        return this.#energy;
    }
    set energy(value) {
        this.#energy = value;
        const input = document.querySelector('[name="energy"]');
        if (input && parseInt(input.value) !== Math.round(value)) {
            input.value = Math.round(value);
        }
        this.updateSliderOutput('energy', Math.round(value));
    }
    get height() {
        return this.#height;
    }
    set height(value) {
        this.canvas.height = this.preview.height = this.#height = value;
        this.updateDimensionsBadge();
    }
    constructor() {
        this.preview = document.getElementById('preview');
        this.canvas = document.getElementById('canvas');
        this.canvasGroup = document.querySelector('.canvas-group');
        this.controls = document.getElementById('control-overlay');
        this.dimensionsBadge = document.getElementById('paper-dimensions');
        this.btnCompare = document.getElementById('button-compare');
        this.btnReplace = document.getElementById('button-replace-image');
        this.textSize = document.getElementById("text-size");
        this.textFont = document.getElementById("text-font");
        this.textArea = document.getElementById("insert-text-area");
        this.wrapBySpace = document.querySelector('input[name="wrap-words-by-spaces"]');
        this.transform = CanvasController.defaultTransform();
        this._renderRaf = null;
        this._previewRaf = null;
        this.sourceImage = null;
        this.height = CanvasController.defaultHeight;
        this.imageUrl = null;
        this.textAlign = "left";
        this.isImageNew = true;
        this.grayscaleCache = null;

        for (let elem of document.querySelectorAll("input[name=text-align]")) {
            if (elem.checked) { this.textAlign = elem.value; }
        }

        // Drag & drop across entire window
        let dragDepth = 0;
        const prevent_default = (event) => {
            event.preventDefault();
            return false;
        };
        document.body.addEventListener('dragenter', (event) => {
            event.preventDefault();
            dragDepth++;
            document.body.classList.add('drag-over');
        });
        document.body.addEventListener('dragleave', (event) => {
            event.preventDefault();
            dragDepth = Math.max(0, dragDepth - 1);
            if (dragDepth === 0) document.body.classList.remove('drag-over');
        });
        document.body.addEventListener('dragover', prevent_default);
        document.body.addEventListener('drop', (event) => {
            dragDepth = 0;
            document.body.classList.remove('drag-over');
            const files = event.dataTransfer?.files;
            if (!files || !files.length) return prevent_default(event);
            const first = files[0];
            if (first.type.startsWith("audio/") || /\.(mp3|wav|ogg|m4a|flac)$/i.test(first.name || "")) {
                if (typeof main !== 'undefined' && main && typeof main.loadAudioFile === 'function') {
                    Panel('panel-noise');
                    const mp3Radio = document.querySelector('input[name="noise-submode"][value="mp3"]');
                    if (mp3Radio) {
                        mp3Radio.checked = true;
                        mp3Radio.dispatchEvent(new Event('change'));
                    }
                    main.loadAudioFile(first);
                }
            } else if (first.type.split("/")[0] === "text") {
                let file_reader = new FileReader();
                file_reader.onload = () => {
                    this.textArea.value = file_reader.result;
                    Dialog.alert("#text-input", () => this.insertText(this.textArea.value));
                };
                file_reader.readAsText(first);
            } else {
                this.useFiles(files);
            }
            return prevent_default(event);
        });

        document.body.addEventListener('paste', (event) => {
            const items = event.clipboardData?.items || [];
            for (let i = 0; i < items.length; i++) {
                if (items[i].kind === 'file' && items[i].type.startsWith('image/')) {
                    const file = items[i].getAsFile();
                    const reader = new FileReader();
                    reader.onload = (e) => {
                        this.loadImageUrl(e.target.result);
                    };
                    reader.readAsDataURL(file);
                    event.preventDefault();
                    break;
                }
            }
        });

        // Hold-to-compare original image
        if (this.btnCompare && this.canvasGroup) {
            const showOrig = () => this.canvasGroup.classList.add('show-original');
            const hideOrig = () => this.canvasGroup.classList.remove('show-original');
            this.btnCompare.addEventListener('pointerdown', showOrig);
            window.addEventListener('pointerup', hideOrig);
            this.btnCompare.addEventListener('pointerleave', hideOrig);
            this.btnCompare.addEventListener('blur', hideOrig);
        }
        const imageFileInput = document.getElementById('image-file-input');
        if (imageFileInput) {
            imageFileInput.addEventListener('change', () => {
                if (imageFileInput.files && imageFileInput.files.length) {
                    this.useFiles(imageFileInput.files);
                    imageFileInput.value = '';
                }
            });
        }

        // Drag-to-pan on preview when zoomed > 100%
        if (this.canvasGroup) {
            let panning = false;
            let startX = 0, startY = 0, origOffsetX = 0, origOffsetY = 0;
            this.canvasGroup.addEventListener('pointerdown', (e) => {
                if (!this.sourceImage || this.transform.scaleX <= 100) return;
                panning = true;
                startX = e.clientX;
                startY = e.clientY;
                origOffsetX = this.transform.offsetX;
                origOffsetY = this.transform.offsetY;
                this.canvasGroup.classList.add('panning');
                this.canvasGroup.setPointerCapture(e.pointerId);
            });
            this.canvasGroup.addEventListener('pointermove', (e) => {
                if (!panning) return;
                const scale = this.canvas.width / (this.canvasGroup.clientWidth || this.canvas.width);
                this.transform.offsetX = Math.round(origOffsetX + (e.clientX - startX) * scale);
                this.transform.offsetY = Math.round(origOffsetY + (e.clientY - startY) * scale);
                this.scheduleRender();
            });
            const endPan = () => {
                if (!panning) return;
                panning = false;
                this.canvasGroup.classList.remove('panning');
            };
            this.canvasGroup.addEventListener('pointerup', endPan);
            this.canvasGroup.addEventListener('pointercancel', endPan);
        }

        this.textArea.style["font-size"] = this.textSize.value + "px";
        this.textArea.style["font-family"] = this.textFont.value;
        this.textArea.style["word-break"] = this.wrapBySpace.checked ? "break-word" : "break-all";

        Ev.put('[name="algo"]'  , 'change', (event) => this.useAlgorithm(event.currentTarget.value), this);
        Ev.put('#insert-text'   , 'click' , () => Dialog.alert("#text-input", () => this.insertText(this.textArea.value)));
        Ev.put('#text-size'     , 'change', () => this.textArea.style["font-size"] = this.textSize.value + "px");
        Ev.put('#text-font'     , 'change', () => this.textArea.style["font-family"] = this.textFont.value);
        Ev.put('input[name="text-align"]', 'change', (event) => {
            this.textAlign = event.currentTarget.value;
            this.textArea.style["text-align"] = this.textAlign;
        }, this);
        Ev.put('input[name="wrap-words-by-spaces"]', 'change',
            () => this.textArea.style["word-break"] = this.wrapBySpace.checked ? "break-word" : "break-all");
        Ev.put('#button-preview'   , 'click', this.activatePreview , this);
        Ev.put('#button-reset'     , 'click', this.reset           , this);

        // Brightness (threshold) live + change
        const thresholdInput = document.querySelector('[name="threshold"]');
        const onThreshold = (val) => {
            this.#threshold = parseInt(val);
            this.updateSliderOutput('threshold', this.#threshold);
            this.isImageNew = true;
            this.schedulePreview();
        };
        if (thresholdInput) {
            thresholdInput.addEventListener('input', (e) => onThreshold(e.currentTarget.value));
            thresholdInput.addEventListener('dblclick', () => {
                thresholdInput.value = CanvasController.defaultThreshold;
                onThreshold(thresholdInput.value);
                thresholdInput.dispatchEvent(new Event('change'));
            });
        }
        Ev.put('[name="threshold"]', 'change', (event) => onThreshold(event.currentTarget.value), this);

        // Energy live + change
        const energyInput = document.querySelector('[name="energy"]');
        const onEnergy = (val) => {
            this.#energy = parseInt(val);
            this.updateSliderOutput('energy', this.#energy);
            this.visualEnergy(this.#energy);
        };
        if (energyInput) {
            energyInput.addEventListener('input', (e) => onEnergy(e.currentTarget.value));
        }
        Ev.put('[name="energy"]', 'change', (event) => onEnergy(event.currentTarget.value), this);

        // Quality output readout + speed preset buttons
        const qualityInput = document.querySelector('[name="quality"]');
        const speedPresetBtns = Array.from(document.querySelectorAll('.speed-presets button[data-quality]'));
        if (qualityInput) {
            const syncQ = () => {
                this.updateSliderOutput('quality', qualityInput.value);
                const cur = String(Math.round(parseFloat(qualityInput.value)));
                for (const b of speedPresetBtns) {
                    b.classList.toggle('active', b.getAttribute('data-quality') === cur);
                }
            };
            qualityInput.addEventListener('input', syncQ);
            qualityInput.addEventListener('change', syncQ);
            for (const btn of speedPresetBtns) {
                btn.addEventListener('click', () => {
                    qualityInput.value = btn.getAttribute('data-quality');
                    syncQ();
                    qualityInput.dispatchEvent(new Event('change', { bubbles: true }));
                });
            }
            syncQ();
        }

        // Transparent as white
        Ev.put('[name="transparent-as-white"]', 'change', (event) => {
            this.transparentAsWhite = event.currentTarget.checked;
            if (this.sourceImage) this.scheduleRender();
            else {
                this.isImageNew = true;
                this.activatePreview();
            }
        }, this);

        // Contrast & invert
        const contrastInput = document.querySelector('[name="contrast"]');
        if (contrastInput) {
            const onContrast = (val) => {
                this.transform.contrast = parseInt(val);
                this.updateSliderOutput('contrast', `${this.transform.contrast}%`);
                this.scheduleRender();
            };
            contrastInput.addEventListener('input', (e) => onContrast(e.currentTarget.value));
            contrastInput.addEventListener('dblclick', () => {
                contrastInput.value = 0;
                onContrast(0);
            });
        }
        const invertInput = document.querySelector('[name="invert-colors"]');
        if (invertInput) {
            invertInput.addEventListener('change', (e) => {
                this.transform.invert = e.currentTarget.checked;
                this.scheduleRender();
            });
        }

        // Transform controls: rotate, flip, resize, stretch, align
        const angleInput = document.querySelector('[name="rotate-angle"]');
        const angleNumInput = document.querySelector('[name="rotate-angle-num"]');
        const scaleXInput = document.querySelector('[name="scale-x"]');
        const scaleXNumInput = document.querySelector('[name="scale-x-num"]');
        const scaleYInput = document.querySelector('[name="scale-y"]');
        const scaleYNumInput = document.querySelector('[name="scale-y-num"]');
        const lockAspectInput = document.querySelector('[name="lock-aspect"]');
        const btnRotCcw = document.getElementById('rot-ccw');
        const btnRotCw = document.getElementById('rot-cw');
        const btnFlipH = document.getElementById('flip-h');
        const btnFlipV = document.getElementById('flip-v');
        const btnTransformReset = document.getElementById('transform-reset');

        const clamp = (v, lo, hi) => Math.max(lo, Math.min(hi, v));
        const normalizeAngle = (deg) => {
            let a = ((deg + 180) % 360 + 360) % 360 - 180;
            return a === -180 ? 180 : a;
        };
        const setAngle = (deg) => {
            if (!Number.isFinite(deg)) return;
            this.transform.angle = normalizeAngle(Math.round(deg));
            if (angleInput) angleInput.value = this.transform.angle;
            if (angleNumInput) angleNumInput.value = this.transform.angle;
            this.scheduleRender();
        };

        if (btnRotCcw) btnRotCcw.addEventListener('click', () => setAngle(this.transform.angle - 90));
        if (btnRotCw) btnRotCw.addEventListener('click', () => setAngle(this.transform.angle + 90));
        if (angleInput) {
            angleInput.addEventListener('input', (e) => setAngle(parseInt(e.currentTarget.value)));
            angleInput.addEventListener('dblclick', () => setAngle(0));
        }
        if (angleNumInput) {
            angleNumInput.addEventListener('input', (e) => {
                const v = parseInt(e.currentTarget.value);
                if (!Number.isNaN(v)) setAngle(clamp(v, -180, 180));
            });
            angleNumInput.addEventListener('blur', () => {
                angleNumInput.value = this.transform.angle;
            });
        }

        if (btnFlipH) {
            btnFlipH.addEventListener('click', () => {
                this.transform.flipH = !this.transform.flipH;
                btnFlipH.classList.toggle('active', this.transform.flipH);
                this.scheduleRender();
            });
        }
        if (btnFlipV) {
            btnFlipV.addEventListener('click', () => {
                this.transform.flipV = !this.transform.flipV;
                btnFlipV.classList.toggle('active', this.transform.flipV);
                this.scheduleRender();
            });
        }

        if (lockAspectInput) {
            lockAspectInput.addEventListener('change', (e) => {
                this.transform.lockAspect = e.currentTarget.checked;
            });
        }

        const applyScaleX = (val, syncNum = true) => {
            if (!Number.isFinite(val)) return;
            const nextX = clamp(Math.round(val), 10, 800);
            if (this.transform.lockAspect) {
                const ratio = this.transform.scaleX > 0 ? this.transform.scaleY / this.transform.scaleX : 1;
                const nextY = clamp(Math.round(nextX * ratio), 10, 800);
                this.transform.scaleY = nextY;
                if (scaleYInput) scaleYInput.value = clamp(nextY, 15, 250);
                if (scaleYNumInput) scaleYNumInput.value = nextY;
            }
            this.transform.scaleX = nextX;
            if (nextX <= 100) {
                this.transform.offsetX = 0;
                this.transform.offsetY = 0;
            }
            if (scaleXInput) scaleXInput.value = clamp(nextX, 15, 250);
            if (syncNum && scaleXNumInput) scaleXNumInput.value = nextX;
            this.scheduleRender();
        };

        const applyScaleY = (val, syncNum = true) => {
            if (!Number.isFinite(val)) return;
            const nextY = clamp(Math.round(val), 10, 800);
            if (this.transform.lockAspect) {
                const ratio = this.transform.scaleY > 0 ? this.transform.scaleX / this.transform.scaleY : 1;
                const nextX = clamp(Math.round(nextY * ratio), 10, 800);
                this.transform.scaleX = nextX;
                if (scaleXInput) scaleXInput.value = clamp(nextX, 15, 250);
                if (scaleXNumInput) scaleXNumInput.value = nextX;
            }
            this.transform.scaleY = nextY;
            if (scaleYInput) scaleYInput.value = clamp(nextY, 15, 250);
            if (syncNum && scaleYNumInput) scaleYNumInput.value = nextY;
            this.scheduleRender();
        };

        if (scaleXInput) {
            scaleXInput.addEventListener('input', (e) => applyScaleX(parseInt(e.currentTarget.value), true));
            scaleXInput.addEventListener('dblclick', () => {
                if (this.transform.lockAspect) {
                    this.transform.scaleY = 100;
                    if (scaleYInput) scaleYInput.value = 100;
                    if (scaleYNumInput) scaleYNumInput.value = 100;
                }
                this.transform.scaleX = 100;
                this.transform.offsetX = 0;
                this.transform.offsetY = 0;
                scaleXInput.value = 100;
                if (scaleXNumInput) scaleXNumInput.value = 100;
                this.scheduleRender();
            });
        }
        if (scaleXNumInput) {
            scaleXNumInput.addEventListener('input', (e) => {
                const v = parseInt(e.currentTarget.value);
                if (!Number.isNaN(v) && v >= 10) applyScaleX(v, false);
            });
            scaleXNumInput.addEventListener('change', (e) => {
                const v = parseInt(e.currentTarget.value);
                applyScaleX(Number.isNaN(v) ? 100 : v, true);
            });
            scaleXNumInput.addEventListener('blur', () => {
                scaleXNumInput.value = this.transform.scaleX;
            });
        }

        if (scaleYInput) {
            scaleYInput.addEventListener('input', (e) => applyScaleY(parseInt(e.currentTarget.value), true));
            scaleYInput.addEventListener('dblclick', () => {
                if (this.transform.lockAspect) {
                    this.transform.scaleX = 100;
                    if (scaleXInput) scaleXInput.value = 100;
                    if (scaleXNumInput) scaleXNumInput.value = 100;
                }
                this.transform.scaleY = 100;
                scaleYInput.value = 100;
                if (scaleYNumInput) scaleYNumInput.value = 100;
                this.scheduleRender();
            });
        }
        if (scaleYNumInput) {
            scaleYNumInput.addEventListener('input', (e) => {
                const v = parseInt(e.currentTarget.value);
                if (!Number.isNaN(v) && v >= 10) applyScaleY(v, false);
            });
            scaleYNumInput.addEventListener('change', (e) => {
                const v = parseInt(e.currentTarget.value);
                applyScaleY(Number.isNaN(v) ? 100 : v, true);
            });
            scaleYNumInput.addEventListener('blur', () => {
                scaleYNumInput.value = this.transform.scaleY;
            });
        }

        for (const radio of document.querySelectorAll('input[name="align-x"]')) {
            radio.addEventListener('change', (e) => {
                if (e.currentTarget.checked) {
                    this.transform.alignX = e.currentTarget.value;
                    this.scheduleRender();
                }
            });
        }

        if (btnTransformReset) {
            btnTransformReset.addEventListener('click', () => {
                this.resetTransform();
                if (this.sourceImage) this.renderImage();
            });
        }
    }
    updateSliderOutput(name, text) {
        const out = document.querySelector(`output.slider-value[data-for="${name}"]`);
        if (out) out.textContent = String(text);
    }
    updateDimensionsBadge() {
        if (!this.dimensionsBadge) return;
        const w = this.canvas.width;
        const h = this.canvas.height;
        const cm = (h / 80).toFixed(1);
        this.dimensionsBadge.textContent = `${w} × ${h} px · ${cm} cm`;
    }
    syncTransformInputs() {
        const t = this.transform;
        const setVal = (sel, val) => {
            const el = document.querySelector(sel);
            if (el) el.value = val;
        };
        setVal('[name="rotate-angle"]', t.angle);
        setVal('[name="rotate-angle-num"]', t.angle);
        setVal('[name="scale-x"]', Math.max(15, Math.min(250, t.scaleX)));
        setVal('[name="scale-x-num"]', t.scaleX);
        setVal('[name="scale-y"]', Math.max(15, Math.min(250, t.scaleY)));
        setVal('[name="scale-y-num"]', t.scaleY);
        setVal('[name="contrast"]', t.contrast);
        this.updateSliderOutput('contrast', `${t.contrast}%`);
        const lockEl = document.querySelector('[name="lock-aspect"]');
        if (lockEl) lockEl.checked = t.lockAspect;
        const invEl = document.querySelector('[name="invert-colors"]');
        if (invEl) invEl.checked = t.invert;
        const btnFlipH = document.getElementById('flip-h');
        const btnFlipV = document.getElementById('flip-v');
        if (btnFlipH) btnFlipH.classList.toggle('active', t.flipH);
        if (btnFlipV) btnFlipV.classList.toggle('active', t.flipV);
        const alignEl = document.querySelector(`input[name="align-x"][value="${t.alignX}"]`);
        if (alignEl) alignEl.checked = true;
    }
    resetTransform() {
        this.transform = CanvasController.defaultTransform();
        this.syncTransformInputs();
    }
    scheduleRender() {
        if (!this.sourceImage) return;
        if (this._renderRaf) return;
        this._renderRaf = requestAnimationFrame(() => {
            this._renderRaf = null;
            this.renderImage();
        });
    }
    schedulePreview() {
        if (!this.imageUrl) return;
        if (this._previewRaf) return;
        this._previewRaf = requestAnimationFrame(() => {
            this._previewRaf = null;
            this.activatePreview();
        });
    }
    useAlgorithm(name) {
        this.algorithm = name;
        this.threshold = CanvasController.defaultThreshold;
        this.energy = (name == 'algo-direct' ? 96 : 64);
        this.visualEnergy(this.energy);
        this.isImageNew = true;
        this.activatePreview();
    }
    visualEnergy(amount) {
        let rate = amount / 256;
        let brightness = Math.max(1.6 - rate * 1.5, 0.75),
            contrast = 1 + rate * 2;
        this.preview.style.filter = `brightness(${brightness}) contrast(${contrast})`;
    }
    activatePreview() {
        if (!this.imageUrl) return;
        let preview = this.preview;
        let threshold = Math.min(this.threshold, 255);
        let canvas = this.canvas;
        let w = canvas.width, h = canvas.height;
        preview.width = w; preview.height = h;
        let context_c = canvas.getContext('2d');
        let context_p = preview.getContext('2d');
        let rgba_data = context_c.getImageData(0, 0, w, h);
        let gray_data = (this.grayscaleCache =
            this.isImageNew || !this.grayscaleCache
                ? monoGrayscale(
                      new Uint32Array(rgba_data.data.buffer),
                      threshold,
                      this.transparentAsWhite
                  )
                : this.grayscaleCache).slice(0);
        /** @type {Uint8ClampedArray} */
        let result;
        switch (this.algorithm) {
            case 'algo-direct':
                result = monoDirect(gray_data, w, h);
                break;
            case 'algo-steinberg':
                result = monoSteinberg(gray_data, w, h);
                break;
            case 'algo-halftone':
                result = monoHalftone(gray_data, w, h);
                break;
        }
        this.previewPbm = monoToPbm(result);
        let rgba = new Uint8ClampedArray(monoToRgba(result).buffer);
        context_p.putImageData(new ImageData(rgba, w, h), 0, 0);
        this.isImageNew = false;
    }
    renderImage() {
        const img = this.sourceImage;
        if (!img) return;
        const canvas = this.canvas;
        const ctx = canvas.getContext('2d');
        const t = this.transform;
        const paperW = canvas.width;
        const sw = img.naturalWidth || img.width;
        const sh = img.naturalHeight || img.height;
        if (!sw || !sh) return;

        const rad = t.angle * Math.PI / 180;
        const cos = Math.abs(Math.cos(rad));
        const sin = Math.abs(Math.sin(rad));
        const rotW = sw * cos + sh * sin;
        const rotH = sw * sin + sh * cos;

        const baseScale = paperW / rotW;
        const baseH = rotH * baseScale;
        const sx = t.scaleX / 100;
        const sy = t.scaleY / 100;

        // Pure non-cropping stretch & resize:
        // - scaleX <= 100%: shrinks width on paper (aligned left/center/right), scaleY stretches height.
        // - scaleX > 100%: stretches horizontally by fitting the sx:sy ratio into full 384px paper width without cropping.
        let effSx = sx;
        let effSy = sy;
        if (sx > 1.0) {
            effSx = 1.0;
            effSy = sy / sx;
        }

        const drawW = Math.max(8, Math.round(paperW * effSx));
        const drawH = Math.max(16, Math.min(12000, Math.round(baseH * effSy)));

        this.height = drawH;
        ctx.save();
        ctx.clearRect(0, 0, paperW, drawH);
        if (this.transparentAsWhite) {
            ctx.fillStyle = '#ffffff';
            ctx.fillRect(0, 0, paperW, drawH);
        }

        let cx;
        if (drawW < paperW) {
            if (t.alignX === 'left') cx = drawW / 2;
            else if (t.alignX === 'right') cx = paperW - drawW / 2;
            else cx = paperW / 2;
        } else {
            cx = paperW / 2;
        }
        const cy = drawH / 2;

        if (this.canvasGroup) {
            this.canvasGroup.classList.remove('pannable');
        }

        ctx.translate(cx, cy);
        ctx.scale(effSx * (t.flipH ? -1 : 1), effSy * (t.flipV ? -1 : 1));
        ctx.rotate(rad);

        const filters = [];
        if (t.contrast !== 0) filters.push(`contrast(${Math.max(10, 100 + t.contrast)}%)`);
        if (t.invert) filters.push('invert(100%)');
        ctx.filter = filters.length ? filters.join(' ') : 'none';

        const fitW = sw * baseScale;
        const fitH = sh * baseScale;
        ctx.drawImage(img, -fitW / 2, -fitH / 2, fitW, fitH);
        ctx.restore();

        this.isImageNew = true;
        this.activatePreview();
    }
    loadImageUrl(url, resetEdits = true) {
        this.imageUrl = url;
        if (resetEdits) this.resetTransform();
        this.putImage(url);
        this.controls.classList.add('hidden');
        if (this.btnCompare) this.btnCompare.classList.remove('hidden');
        if (this.btnReplace) this.btnReplace.classList.remove('hidden');
    }
    putImage(url) {
        const img = document.getElementById('img');
        img.onload = () => {
            this.sourceImage = img;
            this.renderImage();
            hint('#button-print');
        };
        img.src = '';
        img.src = url;
    }
    useFiles(files) {
        const use_files = (files) => {
            let file = files[0];
            if (!file) return;
            let url = URL.createObjectURL(file);
            this.loadImageUrl(url, true);
        };
        if (files) { use_files(files); return; }
        document.querySelectorAll('.dummy').forEach(e => e.remove());
        let input = document.createElement('input');
        input.classList.add('dummy');
        input.type = 'file';
        input.accept = 'image/*';
        input.addEventListener('change', () => {
            use_files(input.files);
        });
        hidden_area.appendChild(input);
        input.click();
    }
    insertText(text) {
        if (text == null || text.trim() == "") { return false; }

        const text_size = parseInt(this.textSize.value) || 24;
        const text_font = this.textFont.value;
        const y_step = Math.round(text_size * 1.2);

        const tempCanvas = document.createElement('canvas');
        tempCanvas.width = this.canvas.width;
        const ctx = tempCanvas.getContext("2d");
        let canvas_font = text_size + "px " + text_font;
        const padding = 8;
        const max_width = tempCanvas.width - padding * 2;

        let lines = [];
        ctx.font = canvas_font;
        for (let paragraph of text.split("\n")) {
            if (!paragraph) {
                lines.push("");
                continue;
            }
            let remaining = paragraph;
            while (ctx.measureText(remaining).width > max_width) {
                let lo = 1, hi = remaining.length;
                while (lo < hi) {
                    let mid = Math.ceil((lo + hi) / 2);
                    if (ctx.measureText(remaining.slice(0, mid)).width <= max_width) lo = mid;
                    else hi = mid - 1;
                }
                let split_pos = lo;
                if (this.wrapBySpace.checked) {
                    let space_pos = remaining.lastIndexOf(" ", split_pos);
                    if (space_pos > 0) split_pos = space_pos;
                }
                lines.push(remaining.slice(0, split_pos).trimEnd());
                remaining = remaining.slice(split_pos).trimStart();
            }
            lines.push(remaining);
        }

        tempCanvas.height = Math.max(y_step * 2, lines.length * y_step + padding * 2);
        ctx.fillStyle = "#ffffff";
        ctx.fillRect(0, 0, tempCanvas.width, tempCanvas.height);
        ctx.fillStyle = "#000000";
        ctx.font = canvas_font;
        ctx.textBaseline = "top";

        let y_pos = padding;
        for (let line of lines) {
            let x_pos = padding;
            const lw = ctx.measureText(line).width;
            if (this.textAlign === "right") {
                x_pos = Math.max(tempCanvas.width - padding - lw, padding);
            } else if (this.textAlign === "center") {
                x_pos = Math.max((tempCanvas.width - lw) / 2, padding);
            }
            ctx.fillText(line, x_pos, y_pos);
            y_pos += y_step;
        }

        this.useAlgorithm('algo-direct');
        this.threshold = 128;
        this.loadImageUrl(tempCanvas.toDataURL(), true);
        hint('#button-print');
        return true;
    }
    reset() {
        this.sourceImage = null;
        this.imageUrl = null;
        this.resetTransform();
        this.height = CanvasController.defaultHeight;
        this.canvas.getContext('2d').clearRect(0, 0, this.canvas.width, this.canvas.height);
        this.preview.getContext('2d').clearRect(0, 0, this.preview.width, this.preview.height);
        this.isImageNew = true;
        this.grayscaleCache = null;
        this.previewPbm = null;
        if (this.canvasGroup) {
            this.canvasGroup.classList.remove('pannable', 'panning', 'show-original');
        }
        this.controls.classList.remove('hidden');
        if (this.btnCompare) this.btnCompare.classList.add('hidden');
        if (this.btnReplace) this.btnReplace.classList.add('hidden');

        for (let elem of Array.from(document.getElementsByClassName("hint"))) {
            elem.classList.remove("hint");
        }
    }

    makePbm() {
        let blob = new Blob([`P4\n${this.canvas.width} ${this.canvas.height}\n`, this.previewPbm]);
        return blob;
    }
}

/** Global variable indicating current language */
var language = navigator.language;

/** @param {Document} doc */
function applyI18nToDom(doc) {
    doc = doc || document;
    let elements = doc.querySelectorAll('*[data-i18n]');
    let i18n_data, translated_string;
    doc.querySelector('html').lang = language;
    elements.forEach(element => {
        i18n_data = element.getAttribute('data-i18n');
        translated_string = i18n(i18n_data);
        if (translated_string === i18n_data) return;
        // element.innerText = translated_string;
        if (element.firstChild && element.firstChild.textContent !== translated_string)
            element.firstChild.textContent = translated_string;
    });
}
async function initI18n(current_language) {
    if (typeof i18n === 'undefined') return;
    /** @type {HTMLSelectElement} */
    let language_select = document.getElementById('select-language');
    /** @type {{ [code: string]: string }} */
    let list = await fetch('./lang/list.json').then(r => r.json());
    let use_language = async (value) => {
        language = value;
        i18n.useLanguage(language);
        i18n.add(value, await fetch(`./lang/${value}.json`).then(r => r.json()), true);
        applyI18nToDom();
    }
    language_select.addEventListener('change', () => use_language(language_select.value));
    for (let code in list) {
        let option = document.createElement('option');
        option.value = code;
        option.innerText = list[code];
        option.addEventListener('click', (event) => {
            /** @type {HTMLOptionElement} */
            let option = event.currentTarget;
            let value = option.value;
            option.selected = true;
            language_select.selectedIndex = option.index;
            use_language(value);
            Notice.note('welcome');
        });
        language_select.appendChild(option);
    }
    if (!navigator.languages) {
        if (!navigator.language) return;
        else navigator.languages = [navigator.language, 'en-US'];
    }
    if (current_language) {
        for (let option of language_select.children)
            if (option.value === current_language)
                option.click();
    } else {
        for (let code of navigator.languages) {
            const match = list[code]
                ? code
                : Object.keys(list).find(k => k.toLowerCase().startsWith(code.split('-')[0].toLowerCase() + '-'));
            if (match) {
                for (let option of language_select.children) {
                    if (option.value === match) {
                        option.setAttribute('data-default', '');
                        option.click();
                        return;
                    }
                }
            }
        }
    }
}

async function testI18n(lang) {
    i18n.useLanguage(lang);
    i18n.add(lang, await fetch(`/lang/${lang}-ex.jsonc`)
        .then(r => r.text())    // jsonc: JSON with comment
        .then(t => JSON.parse(t.replace(/\s*\/\/.*/g, '')))
    , true);
}

async function fakeAndroid(enable) {
    await callApi('/set', { 'is_android': enable });
    window.location.reload();
}

class Main {
    promise;
    /** @type {CanvasController} */
    canvasController;
    deviceOptions;
    testUnknownDevice;
    /** An object containing configuration, fetched from server */
    settings;
    selectorMap;
    /**
     * There are race conditions in initialization query/set,
     * use this flag to avoid
     */
    allowSet;
    devices;
    connected;
    connectPromise;
    isPrinting;
    cancelPrintRequested;
    hasServer;
    useWebBluetooth;
    /** @type {WebBlePrinter | null} */
    webBle;
    _deferredInstallPrompt;
    constructor() {
        this.allowSet = false;
        this.testUnknownDevice = false;
        this.deviceOptions = document.getElementById('device-options');
        this.settings = {};
        this.selectorMap = {};
        this.devices = [];
        this.connected = false;
        this.connectPromise = null;
        this.isPrinting = false;
        this.cancelPrintRequested = false;
        this.hasServer = false;
        this.useWebBluetooth = false;
        this._deferredInstallPrompt = null;
        this.webBle = typeof WebBlePrinter === 'function' ? new WebBlePrinter() : null;
        if (this.webBle) {
            this.webBle.onDisconnect(() => {
                this.connected = false;
                if (this.useWebBluetooth) Notice.warn('disconnected-device');
            });
            this.webBle.onLog((_line, allLines) => {
                const rec = document.getElementById('error-record');
                if (rec) rec.textContent = allLines.join('\n');
            });
            // Release GATT connection cleanly on refresh/close (prevents Pixel Android 15/16 zombie links)
            const cleanupBle = () => {
                if (this.webBle) this.webBle.disconnectSync();
            };
            window.addEventListener('pagehide', cleanupBle);
            window.addEventListener('beforeunload', cleanupBle);
        }
        this.initPwa();
        // window.addEventListener('unload', () => this.exit());
        /** @type {HTMLIFrameElement} */
        let iframe = document.getElementById('frame');
        iframe.addEventListener('load', () => {
            if (!iframe.contentWindow.NodeList.prototype.forEach)
                iframe.contentWindow.NodeList.prototype.forEach = NodeList.prototype.forEach;
            iframe.contentDocument.body.classList.value = document.body.classList.value;
            iframe.contentDocument.body.addEventListener('keyup', (event) => {
                if (event.key === 'Escape' || event.keyCode === 27) {
                    document.body.dispatchEvent(
                        new KeyboardEvent('keyup', { key: 'Escape', keyCode: 27 })
                    );
                }
            });
            applyI18nToDom(iframe.contentDocument);
        });

        this.canvasController = new CanvasController();
        this.audioEngine = typeof PrinterAudioEngine === 'function' ? new PrinterAudioEngine() : null;

        Ev.put('#button-exit'     , 'click', () => this.exit(false), this);
        Ev.put('#button-print'    , 'click', this.print, this);
        Ev.put('#button-stop'     , 'click', () => { this.cancelPrintRequested = true; }, this);
        Ev.put('#button-noise-play', 'click', this.playNoise, this);
        Ev.put('#button-noise-stop', 'click', () => { this.cancelPrintRequested = true; }, this);
        Ev.put('#button-retract-paper', 'click', () => this.movePaper('retract'), this);
        Ev.put('#button-feed-paper'   , 'click', () => this.movePaper('feed'), this);
        Ev.put('#device-refresh'  , 'click', this.searchDevices, this);

        const noiseSpeedInput = document.querySelector('[name="noise-speed"]');
        if (noiseSpeedInput) {
            noiseSpeedInput.addEventListener('input', (e) =>
                this.canvasController.updateSliderOutput('noise-speed', e.currentTarget.value)
            );
        }
        const noiseRepeatsInput = document.querySelector('[name="noise-repeats"]');
        if (noiseRepeatsInput) {
            noiseRepeatsInput.addEventListener('input', (e) =>
                this.canvasController.updateSliderOutput('noise-repeats', `${e.currentTarget.value}×`)
            );
        }

        this.initMp3Player();
        Ev.put('#button-exit'     , 'contextmenu', (event) => (event.preventDefault(), this.exit(true)), this);
        Ev.put('#set-accessibility'   , 'click', () => Dialog.alert('#accessibility'));
        Ev.put('a[target="frame"]', 'click', () => Dialog.alert('#frame'));
        Ev.put('#test-unknown-device' , 'click', () => {
            this.testUnknownDevice = true;
            Panel('panel-print');
            Hider.show('print');
            this.searchDevices();
            Notice.wait(i18n('scanning-for-all-bluetooth-devices-nearby'));
        });

        this.conf('#device-options', 'change', 'printer',
            (value) => {
                if (!value || this.useWebBluetooth) return;
                this.connected = false;
                this.connectPromise = callApi('./connect', { device: value })
                    .then(() => { this.connected = true; })
                    .catch(() => { this.connected = false; });
                return this.connectPromise;
            }
        );
        const wbToggle = document.querySelector('[name="use-web-bluetooth"]');
        if (wbToggle) {
            wbToggle.addEventListener('change', (e) => {
                this.useWebBluetooth = e.currentTarget.checked || !this.hasServer;
                this.settings['use_web_bluetooth'] = this.useWebBluetooth;
                this.connected = this.useWebBluetooth ? Boolean(this.webBle && this.webBle.isConnected) : false;
                this.updateTransportUi();
                this.set({ use_web_bluetooth: this.useWebBluetooth });
            });
        }
        const safeModeToggle = document.querySelector('[name="ble-safe-mode"]');
        if (safeModeToggle) {
            safeModeToggle.addEventListener('change', (e) => {
                const enabled = e.currentTarget.checked;
                this.settings['ble_safe_mode'] = enabled;
                if (this.webBle) this.webBle.setSafeMode(enabled);
                this.set({ ble_safe_mode: enabled });
            });
        }
        const btnBleDisconnect = document.getElementById('button-ble-disconnect');
        if (btnBleDisconnect) {
            btnBleDisconnect.addEventListener('click', async () => {
                if (!this.webBle) return;
                await this.webBle.disconnect();
                this.connected = false;
                Notice.note('disconnected-device');
            });
        }
        const btnBleTest = document.getElementById('button-ble-test');
        if (btnBleTest) {
            btnBleTest.addEventListener('click', async () => {
                if (!this.webBle || this.isPrinting) return;
                this.isPrinting = true;
                try {
                    Notice.wait('connecting');
                    await this.webBle.runDiagnostics();
                    Panel('panel-error');
                    Notice.note('finished');
                } catch (err) {
                    console.error('[WebBLE] diag error:', err);
                    this.webBle.log(`DIAG ERROR: ${err?.name || ''} ${err?.message || err}`);
                    Panel('panel-error');
                    Notice.error(err?.message || String(err));
                } finally {
                    this.isPrinting = false;
                }
            });
        }
        this.conf('[name="algo"]'  , 'change', 'mono_algorithm',
            (value) => this.settings['text_mode'] = (value === 'algo-direct')
        );
        this.conf('[name="dry-run"]', 'change', 'dry_run',
            (checked) => checked && Notice.note('dry-run-test-print-process-only')
        );

        const apply_class = (class_name, value) => {
            for (let d of [document, iframe.contentDocument])
                value ? d.body.classList.add(class_name)
                    : d.body.classList.remove(class_name);
        };
        // const toggle_class = (class_name) => (value) => apply_class(class_name, value);
        const conf = (...keys) => {
            for (let key of keys)
                this.conf(
                    '[name="' + key + '"]', 'change',
                    key.replace(/-/g, '_')
                );
        };
        const conf_class = (...keys) => {
            for (let key of keys)
                this.conf(
                    '[name="' + key + '"]', 'change',
                    key.replace(/-/g, '_'),
                    value => apply_class(key, value)
                );
        };

        conf(
            'scan-time',
            'transparent-as-white',
            'wrap-words-by-spaces',
            'threshold',
            'energy',
            'quality',
            'flip'
        );
        conf_class(
            'no-animation',
            'large-font',
            'force-rtl',
            'dark-theme',
            'high-contrast'
        );

        const syncNativeTheme = () => {
            if (!WebBlePrinter.hasNativeAndroidBle()) return;
            try {
                const isDark = document.body.classList.contains('dark-theme') ||
                    (window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches);
                window.AndroidBle.setSystemBarTheme(Boolean(isDark));
            } catch (_) {}
        };
        const darkInput = document.querySelector('[name="dark-theme"]');
        if (darkInput) {
            darkInput.addEventListener('change', () => setTimeout(syncNativeTheme, 0));
        }

        this.promise = new Promise(async (resolve, reject) => {
            if (WebBlePrinter.hasNativeAndroidBle()) {
                document.body.classList.add('native-apk', 'android');
            }
            await this.loadConfig();
            await initI18n(this.settings['language']);
            this.updateTransportUi();
            await this.activateConfig();
            syncNativeTheme();

            // one exception
            this.conf('#select-language', 'change', 'language');

            if (this.settings['is_android']) {
                document.body.classList.add('android');
                // select[multiple] doesn't work well with Android WebView
                let div = document.createElement('div');
                let select = document.getElementById('select-language');
                Array.from(select.children).forEach(e => {
                    e.selected = false;
                    e.addEventListener('click', () => this.set({ language: e.value }));
                    div.appendChild(e);
                });
                div.id = 'select-language';
                select.replaceWith(div);
            }
            if (typeof initKeyboardShortcuts === 'function') initKeyboardShortcuts();
            // this.searchDevices();
            document.body.classList.remove('hard-animation');
            document.querySelector('main').classList.remove('hard-hidden');
            document.getElementById('loading-screen').classList.add('hidden');
            resolve();
        });
    }
    static STORAGE_KEY = 'cat-printer-pwa-settings-v4';
    static defaultSettings() {
        return {
            version: 4,
            first_run: false,
            scan_time: 4,
            dry_run: false,
            energy: 64,
            quality: 20,
            dark_theme: window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches,
            mono_algorithm: 'algo-steinberg',
            text_mode: false,
            transparent_as_white: true,
            flip: false
        };
    }
    initPwa() {
        if (WebBlePrinter.hasNativeAndroidBle()) {
            const btnInstall = document.getElementById('button-install-pwa');
            if (btnInstall) btnInstall.classList.add('hidden');
            return;
        }
        if ('serviceWorker' in navigator && (location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1')) {
            navigator.serviceWorker.register('./sw.js').catch(() => {});
        }
        const btnInstall = document.getElementById('button-install-pwa');
        window.addEventListener('beforeinstallprompt', (e) => {
            e.preventDefault();
            this._deferredInstallPrompt = e;
            if (btnInstall) btnInstall.classList.remove('hidden');
        });
        window.addEventListener('appinstalled', () => {
            this._deferredInstallPrompt = null;
            if (btnInstall) btnInstall.classList.add('hidden');
        });
        if (btnInstall) {
            btnInstall.addEventListener('click', async () => {
                if (!this._deferredInstallPrompt) return;
                this._deferredInstallPrompt.prompt();
                try { await this._deferredInstallPrompt.userChoice; } catch (_) {}
                this._deferredInstallPrompt = null;
                btnInstall.classList.add('hidden');
            });
        }
    }
    updateTransportUi() {
        const btnExit = document.getElementById('button-exit');
        const rowScanTime = document.getElementById('row-scan-time');
        const wbToggle = document.querySelector('[name="use-web-bluetooth"]');
        const rowSafeMode = document.getElementById('row-ble-safe-mode');
        const safeModeToggle = document.querySelector('[name="ble-safe-mode"]');
        const btnDisconnect = document.getElementById('button-ble-disconnect');
        const btnBleTest = document.getElementById('button-ble-test');
        const btnBleLog = document.getElementById('button-ble-log');
        const btnRefresh = document.getElementById('device-refresh');
        if (btnExit) btnExit.classList.toggle('hidden', !this.hasServer);
        if (rowScanTime) rowScanTime.classList.toggle('hidden', this.useWebBluetooth);
        if (rowSafeMode) rowSafeMode.classList.toggle('hidden', !this.useWebBluetooth);
        if (btnDisconnect) btnDisconnect.classList.toggle('hidden', !this.useWebBluetooth);
        if (btnBleTest) btnBleTest.classList.toggle('hidden', !this.useWebBluetooth);
        if (btnBleLog) btnBleLog.classList.toggle('hidden', !this.useWebBluetooth);
        if (wbToggle) {
            wbToggle.checked = this.useWebBluetooth;
            wbToggle.disabled = !this.hasServer;
        }
        if (safeModeToggle && this.webBle) {
            const safeVal = this.settings['ble_safe_mode'] !== undefined
                ? Boolean(this.settings['ble_safe_mode'])
                : WebBlePrinter.isAndroidBrowser();
            safeModeToggle.checked = safeVal;
            this.webBle.setSafeMode(safeVal);
        }
        if (btnRefresh) {
            btnRefresh.setAttribute('data-i18n', this.useWebBluetooth ? 'connect-bluetooth' : 'scan');
            applyI18nToDom();
        }
    }
    query(key) { return this.settings[key]; }
    /** Sync setting(s) to server or localStorage */
    async set(body, errorPreHandler) {
        if (!this.allowSet) return null;
        if (this.hasServer) {
            return await callApi('./set', body, errorPreHandler);
        }
        try {
            Object.assign(this.settings, body || {});
            localStorage.setItem(Main.STORAGE_KEY, JSON.stringify(this.settings));
        } catch (_) {}
        return {};
    }
    /**
     * Load saved config from server if available, otherwise switch to standalone PWA Web Bluetooth mode.
     */
    async loadConfig() {
        // Only probe Python server.py when served over plain HTTP (default port 8095 or ?server).
        // On HTTPS (GitHub Pages / PWA) go straight to standalone Web Bluetooth + localStorage with zero /query requests.
        const shouldProbeServer = (
            location.protocol === 'http:' &&
            (location.port === '8095' || location.search.includes('server'))
        );
        if (shouldProbeServer) {
            try {
                const resp = await fetch('./query', { method: 'POST', body: '{}' });
                const ct = resp.headers.get('Content-Type') || '';
                if (resp.ok && ct.includes('application/json')) {
                    this.settings = await resp.json();
                    this.hasServer = true;
                    this.useWebBluetooth = Boolean(this.settings['use_web_bluetooth']);
                    console.info('[Cat-Printer] Mode: Python server' + (this.useWebBluetooth ? ' + Web Bluetooth' : ' (bleak)'));
                    this.updateTransportUi();
                    return;
                }
            } catch (_) {
                // Static host / offline PWA mode
            }
        }
        this.hasServer = false;
        this.useWebBluetooth = true;
        console.info('[Cat-Printer] Mode: Standalone PWA (Web Bluetooth)');
        let saved = {};
        try {
            saved = JSON.parse(localStorage.getItem(Main.STORAGE_KEY) || '{}') || {};
        } catch (_) {}
        this.settings = Object.assign(Main.defaultSettings(), saved);
        this.updateTransportUi();
    }
    /**
     * Activate all setters with corresponding values in settings.
     * Before calling, please first loadConfig & do `attachSetter` on all desired elements/inputs.
     * After the load, will save config to server again in order to sync default values.
     * Then, if permitted, every single change will sync to server instantly
     */
    async activateConfig() {
        this.allowSet = false;
        if (this.settings['first_run'])
            Dialog.alert('#accessibility', () => this.set({ first_run: false }));
        for (let key in this.settings) {
            if (this.selectorMap[key] === undefined) continue;
            let value = this.settings[key];
            Ev.dispatch(this.selectorMap[key], 'change', { value: value });
            if (key === 'threshold' || key === 'energy' || key === 'quality') {
                this.canvasController.updateSliderOutput(key, value);
            }
        }
        this.allowSet = true;
        await this.set(this.settings);
    }
    /**
     * Create an event handler and attach to selected elements, that change/reflect `settings`
     * @param {string} attribute The setting to change, i.e. `this.setting[attribute] = value;`
     * @param {(value: any) => any} callback Optional additinal post-procedure to call, with a *reasonable* value as parameter
     */
    conf(selector, type, attribute, callback) {
        this.selectorMap[attribute] = selector;
        Ev.put(selector, type, event => {
            event.stopPropagation();
            event.cancelBubble = true;
            let input = event.currentTarget;
            let value;
            // Get the *reasonable* value
            switch (input.type) {
                case 'number':
                case 'range':
                    value = parseFloat(input.value); break;
                case 'checkbox':
                    value = input.checked; break;
                case 'radio':
                    if (input.checked) value = input.value; break;
                default:
                    value = input.value;
            }
            this.settings[attribute] = value;
            this.set({ [attribute]: value });
            return callback ? callback(value) : undefined;
        }, this);
    }
    async exit(reset) {
        Notice.wait('exiting');
        if (reset &&
            (await Dialog.confirm(
                i18n('reset-configuration-'),
                value => !!value, true)
            )
        )
            this.settings['version'] = -1;
        await this.set(this.settings);
        if (this.hasServer) await callApi('./exit');
        window.close();
        // Browser may block the exit
        Notice.note('you-can-close-this-page-manually');
    }
    /** @param {Response} response */
    async handleBluetoothProblem(response) {
        // Not complete yet, it's different across other platforms
        let error_details = await response.json();
        if (
            error_details.name === 'org.bluez.Error.NotReady' ||
            error_details.name === 'org.freedesktop.DBus.Error.UnknownObject' ||
            error_details.details.includes('not turned on') ||
            error_details.details.includes('No powered Bluetooth adapter') ||
            error_details.details.includes('WinError -2147020577')
        ) Notice.warn('please-enable-bluetooth');
        else if (
            error_details.details.includes('no running event loop')
        ) Notice.error('internal-error-please-see-terminal');
        else
            ErrorHandler.report(
                new Error('API Failure'),
                JSON.stringify(await response.json(), undefined, 4)
            )
        return null;
    }
    async searchDevices() {
        if (this.useWebBluetooth) {
            if (!this.webBle || !WebBlePrinter.isSupported()) {
                Notice.error('web-bluetooth-unsupported');
                return 0;
            }
            try {
                Notice.wait('connecting');
                const dev = await this.webBle.requestAndConnect(this.testUnknownDevice);
                this.testUnknownDevice = false;
                this.connected = true;
                this.devices = [dev];
                this.deviceOptions.innerHTML = '';
                const option = document.createElement('option');
                option.value = `${dev.name},${dev.address}`;
                option.innerText = dev.name;
                this.deviceOptions.appendChild(option);
                Notice.note('connected-device', [dev.name]);
                return 1;
            } catch (err) {
                this.testUnknownDevice = false;
                console.error('[WebBLE] connect error:', err);
                if (this.webBle) this.webBle.log(`ERROR connect: ${err?.name || ''} ${err?.message || err}`);
                if (err && err.name === 'NotFoundError') {
                    Notice.note('no-available-devices-found');
                    return 0;
                }
                Notice.error(err?.message || String(err));
                return 0;
            }
        }
        Notice.wait('scanning-for-devices');
        const search_result = await callApi('./devices', {
            everything: this.testUnknownDevice
        }, this.handleBluetoothProblem);
        this.devices = [];
        this.connected = false;
        if (search_result === null) return 0;
        const devices = this.devices = search_result.devices;
        this.deviceOptions.innerHTML = '';
        if (devices.length === 0) {
            Notice.note('no-available-devices-found');
            hint('#device-refresh');
            return 0;
        }
        Notice.note('found-0-available-devices', [devices.length]);
        hint('#insert-picture');
        for (const device of devices) {
            const option = document.createElement('option');
            option.value = `${device.name},${device.address}`;
            option.innerText = `${device.name}-${device.address.slice(3, 5)}${device.address.slice(0, 2)}`;
            this.deviceOptions.appendChild(option);
        }
        Ev.dispatch('#device-options', 'change');
        return devices.length;
    }
    async ensureConnected() {
        if (this.useWebBluetooth) {
            if (!this.webBle || !WebBlePrinter.isSupported()) {
                Notice.error('web-bluetooth-unsupported');
                return false;
            }
            if (this.webBle.isConnected) {
                this.connected = true;
                return true;
            }
            const count = await this.searchDevices();
            return count > 0 && this.webBle.isConnected;
        }
        if (this.connected) return true;
        const count = await this.searchDevices();
        if (count === 0) {
            Notice.warn('no-available-devices-found');
            return false;
        }
        if (count === 1) {
            if (this.connectPromise) await this.connectPromise;
            return true;
        }
        Notice.note('multiple-devices-found-please-specify-one');
        return false;
    }
    initMp3Player() {
        const viewMp3 = document.getElementById('noise-view-mp3');
        const viewSimple = document.getElementById('noise-view-simple');
        for (const r of document.querySelectorAll('input[name="noise-submode"]')) {
            r.addEventListener('change', (e) => {
                if (!e.currentTarget.checked) return;
                const isMp3 = e.currentTarget.value === 'mp3';
                if (viewMp3) viewMp3.classList.toggle('hidden', !isMp3);
                if (viewSimple) viewSimple.classList.toggle('hidden', isMp3);
                if (isMp3 && this.audioEngine) {
                    this.audioEngine.drawVisualization(document.getElementById('mp3-waveform'));
                }
            });
        }

        if (!this.audioEngine) return;
        const waveform = document.getElementById('mp3-waveform');
        const fileInput = document.getElementById('mp3-file-input');
        const btnChoose = document.getElementById('button-mp3-choose');
        const btnFull = document.getElementById('button-mp3-full');
        const btnCalibrate = document.getElementById('button-mp3-calibrate');
        const btnPreview = document.getElementById('button-mp3-preview');
        const btnPreviewStop = document.getElementById('button-mp3-preview-stop');
        const btnPlay = document.getElementById('button-mp3-play');
        const btnStop = document.getElementById('button-mp3-stop');
        const startInput = document.getElementById('mp3-start');
        const endInput = document.getElementById('mp3-end');
        const transposeInput = document.querySelector('[name="mp3-transpose"]');
        const gateInput = document.querySelector('[name="mp3-gate"]');
        const tempoInput = document.querySelector('[name="mp3-tempo"]');

        const redraw = () => this.audioEngine.drawVisualization(waveform);
        const rebuild = () => {
            if (!this.audioEngine.duration) return;
            this.audioEngine.buildSequence();
            this.updateMp3Meta();
            redraw();
        };

        if (fileInput) {
            fileInput.addEventListener('change', () => {
                if (fileInput.files && fileInput.files[0]) {
                    this.loadAudioFile(fileInput.files[0]);
                    fileInput.value = '';
                }
            });
        }

        const syncRangeInputs = () => {
            if (!this.audioEngine.duration) return;
            let s = parseFloat(startInput.value);
            let e = parseFloat(endInput.value);
            if (Number.isNaN(s)) s = 0;
            if (Number.isNaN(e)) e = this.audioEngine.duration;
            s = Math.max(0, Math.min(this.audioEngine.duration - 0.1, s));
            e = Math.max(s + 0.2, Math.min(this.audioEngine.duration, e));
            this.audioEngine.settings.startSec = s;
            this.audioEngine.settings.endSec = e;
            startInput.value = s.toFixed(1);
            endInput.value = e.toFixed(1);
            rebuild();
        };
        if (startInput) startInput.addEventListener('change', syncRangeInputs);
        if (endInput) endInput.addEventListener('change', syncRangeInputs);

        if (btnFull) {
            btnFull.addEventListener('click', () => {
                if (!this.audioEngine.duration) return;
                this.audioEngine.settings.startSec = 0;
                this.audioEngine.settings.endSec = this.audioEngine.duration;
                if (startInput) startInput.value = '0.0';
                if (endInput) endInput.value = this.audioEngine.duration.toFixed(1);
                rebuild();
            });
        }

        // Drag on waveform canvas to select start..end region
        if (waveform) {
            let dragging = false;
            let anchorSec = 0;
            const posToSec = (clientX) => {
                const rect = waveform.getBoundingClientRect();
                const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / (rect.width || 1)));
                return ratio * this.audioEngine.duration;
            };
            waveform.addEventListener('pointerdown', (e) => {
                if (!this.audioEngine.duration) return;
                dragging = true;
                anchorSec = posToSec(e.clientX);
                waveform.setPointerCapture(e.pointerId);
            });
            waveform.addEventListener('pointermove', (e) => {
                if (!dragging || !this.audioEngine.duration) return;
                const cur = posToSec(e.clientX);
                const s = Math.min(anchorSec, cur);
                const en = Math.max(anchorSec, cur);
                if (en - s >= 0.3) {
                    this.audioEngine.settings.startSec = s;
                    this.audioEngine.settings.endSec = en;
                    if (startInput) startInput.value = s.toFixed(1);
                    if (endInput) endInput.value = en.toFixed(1);
                    redraw();
                }
            });
            const endDrag = () => {
                if (!dragging) return;
                dragging = false;
                rebuild();
            };
            waveform.addEventListener('pointerup', endDrag);
            waveform.addEventListener('pointercancel', endDrag);
            redraw();
        }

        for (const r of document.querySelectorAll('input[name="mp3-band"]')) {
            r.addEventListener('change', (e) => {
                if (!e.currentTarget.checked) return;
                this.audioEngine.settings.band = e.currentTarget.value;
                if (this.audioEngine.midSamples) {
                    this.audioEngine.extractPitch();
                    rebuild();
                }
            });
        }

        const centerFocusInput = document.querySelector('[name="mp3-center-focus"]');
        if (centerFocusInput) {
            centerFocusInput.addEventListener('change', (e) => {
                this.audioEngine.settings.centerFocus = e.currentTarget.checked;
                if (this.audioEngine.midSamples) {
                    this.audioEngine.extractPitch();
                    rebuild();
                }
            });
        }

        if (transposeInput) {
            const onTranspose = (v) => {
                const n = parseInt(v, 10) || 0;
                this.audioEngine.settings.transpose = n;
                this.canvasController.updateSliderOutput('mp3-transpose', `${n > 0 ? '+' : ''}${n} st`);
                rebuild();
            };
            transposeInput.addEventListener('input', (e) => onTranspose(e.currentTarget.value));
            transposeInput.addEventListener('dblclick', () => { transposeInput.value = 0; onTranspose(0); });
        }

        if (gateInput) {
            const onGate = (v) => {
                const n = parseInt(v, 10) || 18;
                this.audioEngine.settings.sensitivity = n;
                this.canvasController.updateSliderOutput('mp3-gate', `${n}%`);
                rebuild();
            };
            gateInput.addEventListener('input', (e) => onGate(e.currentTarget.value));
            gateInput.addEventListener('dblclick', () => { gateInput.value = 18; onGate(18); });
        }

        if (tempoInput) {
            const onTempo = (v) => {
                const n = parseFloat(v) || 1.0;
                this.audioEngine.settings.tempo = n;
                this.canvasController.updateSliderOutput('mp3-tempo', `${n.toFixed(2)}×`);
                rebuild();
            };
            tempoInput.addEventListener('input', (e) => onTempo(e.currentTarget.value));
            tempoInput.addEventListener('dblclick', () => { tempoInput.value = 1.0; onTempo(1.0); });
        }

        const noteLenInput = document.querySelector('[name="mp3-note-len"]');
        if (noteLenInput) {
            const onNoteLen = (v) => {
                const n = parseInt(v, 10);
                const val = Number.isNaN(n) ? 100 : n;
                this.audioEngine.settings.minNoteMs = val;
                this.canvasController.updateSliderOutput('mp3-note-len', `${val} ms`);
                rebuild();
            };
            noteLenInput.addEventListener('input', (e) => onNoteLen(e.currentTarget.value));
            noteLenInput.addEventListener('dblclick', () => { noteLenInput.value = 100; onNoteLen(100); });
        }

        if (btnPreview && btnPreviewStop) {
            btnPreview.addEventListener('click', () => {
                if (!this.audioEngine.notes.length) return;
                btnPreview.classList.add('hidden');
                btnPreviewStop.classList.remove('hidden');
                this.audioEngine.startPreview(
                    () => redraw(),
                    () => {
                        btnPreviewStop.classList.add('hidden');
                        btnPreview.classList.remove('hidden');
                        redraw();
                    }
                );
            });
            btnPreviewStop.addEventListener('click', () => {
                this.audioEngine.stopPreview();
            });
        }

        if (btnCalibrate) {
            btnCalibrate.addEventListener('click', () => this.playCalibrationScale());
        }
        if (btnPlay) {
            btnPlay.addEventListener('click', () => this.playMp3OnPrinter());
        }
        if (btnStop) {
            btnStop.addEventListener('click', () => { this.cancelPrintRequested = true; });
        }

        // Redraw waveform when switching back to Noise tab
        const noiseTab = document.querySelector('button[data-panel="panel-noise"]');
        if (noiseTab) {
            noiseTab.addEventListener('click', () => setTimeout(redraw, 0));
        }
    }
    formatTime(sec) {
        const s = Math.max(0, Math.floor(sec));
        const m = Math.floor(s / 60);
        const r = s % 60;
        return `${m}:${String(r).padStart(2, '0')}`;
    }
    updateMp3Meta() {
        const meta = document.getElementById('mp3-file-meta');
        if (!meta || !this.audioEngine || !this.audioEngine.duration) return;
        const activeNotes = this.audioEngine.notes.filter(n => n.speed > 0).length;
        const clipLen = Math.max(0, this.audioEngine.settings.endSec - this.audioEngine.settings.startSec);
        meta.textContent = `${this.audioEngine.fileName} · ${this.formatTime(clipLen)} / ${this.formatTime(this.audioEngine.duration)} · ${activeNotes} tónů`;
    }
    async loadAudioFile(file) {
        if (!this.audioEngine) return;
        Notice.wait('mp3-analyzing');
        try {
            const info = await this.audioEngine.loadFile(file);
            const startInput = document.getElementById('mp3-start');
            const endInput = document.getElementById('mp3-end');
            if (startInput) {
                startInput.max = info.duration.toFixed(1);
                startInput.value = info.startSec.toFixed(1);
            }
            if (endInput) {
                endInput.max = info.duration.toFixed(1);
                endInput.value = info.endSec.toFixed(1);
            }
            const btnPreview = document.getElementById('button-mp3-preview');
            const btnPlay = document.getElementById('button-mp3-play');
            if (btnPreview) btnPreview.disabled = false;
            if (btnPlay) btnPlay.disabled = false;
            this.updateMp3Meta();
            this.audioEngine.drawVisualization(document.getElementById('mp3-waveform'));
            const activeNotes = this.audioEngine.notes.filter(n => n.speed > 0).length;
            Notice.note('mp3-ready', [activeNotes]);
        } catch (err) {
            Notice.error(err?.message || 'Failed to decode audio');
        }
    }
    async playCalibrationScale() {
        if (this.isPrinting) return;
        const oscillate = Boolean(document.querySelector('[name="mp3-oscillate"]')?.checked);
        this.isPrinting = true;
        try {
            if (!(await this.ensureConnected())) return;
            Notice.wait('mp3-calibrate');
            if (this.useWebBluetooth) {
                await this.webBle.playNoise({ pattern: 'calibrate', speed: 8, steps: 48, oscillate });
            } else {
                const response = await fetch('./noise', {
                    method: 'POST',
                    body: JSON.stringify({ pattern: 'calibrate', speed: 8, steps: 48, oscillate })
                });
                if (!response.ok) {
                    const error_data = await response.json();
                    Notice.error(error_data.details || error_data.name);
                    return;
                }
            }
            Notice.note('finished');
        } catch (err) {
            console.error('[WebBLE] error:', err);
            if (this.webBle) this.webBle.log(`ERROR: ${err?.name || ''} ${err?.message || err}`);
            Notice.error(err?.message || String(err));
        } finally {
            this.isPrinting = false;
        }
    }
    async playMp3OnPrinter() {
        if (!this.audioEngine || !this.audioEngine.notes.length || this.isPrinting) return;
        this.audioEngine.stopPreview();
        const oscillate = Boolean(document.querySelector('[name="mp3-oscillate"]')?.checked);
        const batches = this.audioEngine.buildBatches(0.9);
        if (!batches.length) return;

        const btnPlay = document.getElementById('button-mp3-play');
        const btnStop = document.getElementById('button-mp3-stop');
        const waveform = document.getElementById('mp3-waveform');
        const totalEnd = this.audioEngine.settings.endSec;

        this.isPrinting = true;
        this.cancelPrintRequested = false;
        if (btnPlay) btnPlay.classList.add('hidden');
        if (btnStop) btnStop.classList.remove('hidden');

        try {
            if (!(await this.ensureConnected())) return;

            for (let i = 0; i < batches.length; i++) {
                if (this.cancelPrintRequested) {
                    Notice.warn('print-cancelled');
                    return;
                }
                const batch = batches[i];
                this.audioEngine.playheadSec = batch.startSec;
                this.audioEngine.drawVisualization(waveform);
                Notice.wait('mp3-playing-printer', [this.formatTime(batch.startSec), this.formatTime(totalEnd)]);

                if (this.useWebBluetooth) {
                    await this.webBle.playSequence(batch.events, { oscillate, init: i === 0 });
                } else {
                    const response = await fetch('./noise/sequence', {
                        method: 'POST',
                        body: JSON.stringify({
                            notes: batch.events,
                            oscillate,
                            init: i === 0
                        })
                    });
                    if (!response.ok) {
                        const error_data = await response.json();
                        Notice.error(error_data.details || error_data.name);
                        return;
                    }
                }
            }
            if (this.cancelPrintRequested) Notice.warn('print-cancelled');
            else Notice.note('finished');
        } catch (err) {
            console.error('[WebBLE] error:', err);
            if (this.webBle) this.webBle.log(`ERROR: ${err?.name || ''} ${err?.message || err}`);
            Notice.error(err?.message || String(err));
        } finally {
            this.isPrinting = false;
            this.cancelPrintRequested = false;
            this.audioEngine.playheadSec = null;
            this.audioEngine.drawVisualization(waveform);
            if (btnStop) btnStop.classList.add('hidden');
            if (btnPlay) btnPlay.classList.remove('hidden');
        }
    }
    async movePaper(direction = 'retract') {
        if (this.isPrinting) return;
        this.isPrinting = true;
        try {
            if (!(await this.ensureConnected())) return;
            if (this.useWebBluetooth) {
                await this.webBle.movePaper({ direction, steps: 80, speed: 12 });
            } else {
                const response = await fetch('./paper', {
                    method: 'POST',
                    body: JSON.stringify({ direction, steps: 80, speed: 12 })
                });
                if (!response.ok) {
                    const error_data = await response.json();
                    Notice.error(error_data.details || error_data.name);
                    return;
                }
            }
            Notice.note('finished');
        } catch (err) {
            console.error('[WebBLE] error:', err);
            if (this.webBle) this.webBle.log(`ERROR: ${err?.name || ''} ${err?.message || err}`);
            Notice.error(err?.message || String(err));
        } finally {
            this.isPrinting = false;
        }
    }
    async playNoise() {
        if (this.isPrinting) return;
        const pattern = document.querySelector('input[name="noise-pattern"]:checked')?.value || 'buzz';
        const speed = parseInt(document.querySelector('[name="noise-speed"]')?.value || '8', 10) || 8;
        const repeats = Math.max(1, Math.min(20, parseInt(document.querySelector('[name="noise-repeats"]')?.value || '3', 10) || 3));
        const oscillate = Boolean(document.querySelector('[name="noise-oscillate"]')?.checked);

        const btnPlay = document.getElementById('button-noise-play');
        const btnStop = document.getElementById('button-noise-stop');

        this.isPrinting = true;
        this.cancelPrintRequested = false;
        if (btnPlay) btnPlay.classList.add('hidden');
        if (btnStop) btnStop.classList.remove('hidden');

        try {
            if (!(await this.ensureConnected())) return;

            for (let i = 1; i <= repeats; i++) {
                if (this.cancelPrintRequested) {
                    Notice.warn('print-cancelled');
                    return;
                }
                Notice.wait('noise-playing', [i, repeats]);
                if (this.useWebBluetooth) {
                    await this.webBle.playNoise({ pattern, speed, steps: 48, oscillate });
                } else {
                    const response = await fetch('./noise', {
                        method: 'POST',
                        body: JSON.stringify({ pattern, speed, steps: 48, oscillate })
                    });
                    if (!response.ok) {
                        const error_data = await response.json();
                        Notice.error(error_data.details || error_data.name);
                        return;
                    }
                }
            }
            if (this.cancelPrintRequested) Notice.warn('print-cancelled');
            else Notice.note('finished');
        } catch (err) {
            console.error('[WebBLE] error:', err);
            if (this.webBle) this.webBle.log(`ERROR: ${err?.name || ''} ${err?.message || err}`);
            Notice.error(err?.message || String(err));
        } finally {
            this.isPrinting = false;
            this.cancelPrintRequested = false;
            if (btnStop) btnStop.classList.add('hidden');
            if (btnPlay) btnPlay.classList.remove('hidden');
        }
    }
    async print() {
        if (this.canvasController.imageUrl === null || this.isPrinting) return;
        const copiesInput = document.getElementById('print-copies');
        const copies = Math.max(1, Math.min(99, parseInt(copiesInput?.value || '1', 10) || 1));
        if (copiesInput) copiesInput.value = copies;

        const btnPrint = document.getElementById('button-print');
        const btnStop = document.getElementById('button-stop');

        this.isPrinting = true;
        this.cancelPrintRequested = false;
        if (btnPrint) btnPrint.classList.add('hidden');
        if (btnStop) btnStop.classList.remove('hidden');

        try {
            // In Web Bluetooth mode, call ensureConnected FIRST to preserve the browser user gesture!
            if (this.useWebBluetooth) {
                if (!(await this.ensureConnected())) return;
                await this.set(this.settings);
            } else {
                await this.set(this.settings);
                if (!(await this.ensureConnected())) return;
            }

            const pbmBlob = this.useWebBluetooth ? null : this.canvasController.makePbm();
            for (let copyIdx = 1; copyIdx <= copies; copyIdx++) {
                if (this.cancelPrintRequested) {
                    Notice.warn('print-cancelled');
                    return;
                }
                if (copies > 1) Notice.wait('printing-copy', [copyIdx, copies]);
                else Notice.wait('printing');

                if (this.useWebBluetooth) {
                    await this.webBle.printBitmap(
                        this.canvasController.previewPbm,
                        this.canvasController.canvas.width,
                        this.canvasController.canvas.height,
                        {
                            energy: this.settings.energy ?? 64,
                            quality: this.settings.quality ?? 20,
                            flip: Boolean(this.settings.flip),
                            dryRun: Boolean(this.settings.dry_run),
                            textMode: this.settings.mono_algorithm === 'algo-direct'
                        }
                    );
                } else {
                    let response = await fetch('./print', {
                        method: 'POST',
                        body: pbmBlob
                    });

                    if (!response.ok) {
                        let error_data = await response.json();
                        if (/address.+not found|Not connected/.test(error_data.details || '') ||
                                error_data.name === 'EOFError') {
                            this.connected = false;
                            if (await this.searchDevices()) {
                                if (this.connectPromise) await this.connectPromise;
                                response = await fetch('./print', {
                                    method: 'POST',
                                    body: pbmBlob
                                });
                                if (!response.ok) {
                                    error_data = await response.json();
                                    Notice.error(error_data.details || error_data.name);
                                    return;
                                }
                            } else {
                                Notice.error('please-check-if-the-printer-is-down');
                                return;
                            }
                        } else if (error_data.name === 'no-available-devices-found') {
                            Notice.warn('no-available-devices-found');
                            return;
                        } else if ((error_data.name || '').startsWith('Printer fault:')) {
                            Notice.error(error_data.details || error_data.name);
                            return;
                        } else {
                            ErrorHandler.report(
                                new Error('API Failure'),
                                JSON.stringify(error_data, undefined, 4)
                            );
                            return;
                        }
                    }
                }

                if (copyIdx < copies && !this.cancelPrintRequested) {
                    await new Promise(r => setTimeout(r, 400));
                }
            }
            if (this.cancelPrintRequested) Notice.warn('print-cancelled');
            else Notice.note('finished');
        } catch (err) {
            console.error('[WebBLE] error:', err);
            if (this.webBle) this.webBle.log(`ERROR: ${err?.name || ''} ${err?.message || err}`);
            Notice.error(err?.message || String(err));
        } finally {
            this.isPrinting = false;
            this.cancelPrintRequested = false;
            if (btnStop) btnStop.classList.add('hidden');
            if (btnPrint) btnPrint.classList.remove('hidden');
        }
    }
}

var main = new Main();
