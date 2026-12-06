        import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
        import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
        import { getFirestore, collection, addDoc, doc, setDoc, onSnapshot, serverTimestamp, query, where, deleteDoc, writeBatch, getDocs } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
        import {
            PROTEIN_TARGET, FIBER_TARGET, SLOTS, SLOT_NAMES, MEAL_SLOTS, MEAL_NOTES,
            dateKey, ymd, todayStr, parseDateKey, getLogDate, getMillis, normalizeLog,
            calcDayTotals as calcTotals, fmtNet, average, validateWrite,
            macrosOf, indexById, optionDocId, optionsForSlot, searchOptions, uniqueOptionName, planRange, slugify,
            EXERCISE_KINDS, FIELD_UNITS, workoutFor, exerciseHistory, lastSession, prefill, exerciseText,
            dayBurn, baseTdee, weightOn, exerciseBurn, exerciseIdsOf, optionBurn, INTENSITIES, intensitiesFor, intensityOf,
            exerciseLogId, workoutEntryId,
        } from './logic.js';
        import { convertHistory, convertWorkouts, upgradeWorkouts } from './convert.js';

        const userFirebaseConfig = {
            apiKey: "AIzaSyD2tz4O41nHGlWii8tJJk9mDnwlWz7s4WI",
            authDomain: "workouttrackeraldo.firebaseapp.com",
            projectId: "workouttrackeraldo",
            storageBucket: "workouttrackeraldo.firebasestorage.app",
            messagingSenderId: "968007814743",
            appId: "1:968007814743:web:fa4ff9fb92b287c2549d12"
        };

        const app = !getApps().length ? initializeApp(userFirebaseConfig) : getApp();
        const auth = getAuth(app);
        const db = getFirestore(app);
        let currentUser = null;

        let liftForm       = null;        // { optionId } while the lift form is open (today only)
        let liftFormValues = {};          // typed values, keyed `${exerciseId}_${field}`
        let liftSkips      = new Set();   // exercise ids skipped this session

        let currentCalendarDate = new Date();
        let currentLogs    = [];          // sleep, weight, diet breaks
        let workoutOptions = [], workoutOptionsById = new Map();
        let workoutEntries = [];          // one per day: { optionId, date }
        let exercises = [], exercisesById = new Map();
        let exerciseLogs = [];            // what was actually lifted, per exercise per day
        let workoutForm = null;           // Plan tab: { type: 'workout' | 'exercise', editId? }
        let dataReady = false;            // true once meals and workouts have loaded
        const SPINNER = '<span class="inline-block w-4 h-4 border-2 border-slate-300 border-t-emerald-500 rounded-full animate-spin align-[-3px]"></span>';
        let currentOptions = [];          // meal_options, including archived ones
        let optionsById    = new Map();
        let currentEats    = [];          // eat_logs: { optionId, slot, date, timestamp }
        let optionForm     = null;        // { mode: 'log' | 'plan' | 'modal', slot?, editId?, onPlan? } — one at a time
        const openPlanSections = new Set();
        const dbOp = async (fn) => { try { await fn(); return true; } catch(e) { showToast('DB Error: ' + e.message); return false; } };
        const findWorkout   = dateStr => workoutFor(dateStr, workoutEntries);
        const weightLogs    = () => currentLogs.filter(l => l.type === 'weight');
        const burnOf        = dateStr => dayBurn(dateStr, { entries: workoutEntries, workoutOptionsById, exercisesById, exerciseLogs, weightLogs: weightLogs() });
        const getActualTDEE = dateStr => burnOf(dateStr).tdee;
        const currentWeight = () => weightOn(todayStr(), weightLogs());
        // The active exercises a workout option uses, in its order.
        const exercisesFor  = option => exerciseIdsOf(option, workoutOptions, exercises).map(id => exercisesById.get(id)).filter(e => e && !e.archived);
        // Typical burn for an option: resting + its exercises at your latest numbers (or its typical extra if it has none).
        const typicalBurn   = option => {
            const exs = exercisesFor(option), w = currentWeight();
            return baseTdee(w) + (exs.length ? exs.reduce((t, ex) => t + exerciseBurn(ex, prefill(ex, exerciseLogs), w), 0) : optionBurn(option));
        };
        const shortDate = d => parseDateKey(d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
        const calcDayTotals = dateStr => calcTotals(dateStr, currentEats, optionsById);
        const progressBar = (value, max, colorClass) =>
            `<div class="w-full bg-slate-100 rounded-full h-2"><div class="${colorClass} h-2 rounded-full transition-all" style="width:${Math.min(100, Math.round(value / max * 100))}%"></div></div>`;

        // Safe for element content and for attribute values (quotes escaped too).
        const escapeHtml = (str) => String(str ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

        // ── Plan section toggle ────────────────────────────────────
        window.togglePlan = id => {
            const detail  = document.getElementById(`plan-detail-${id}`);
            const chevron = document.getElementById(`plan-chevron-${id}`);
            if (!detail) return;
            const nowHidden = detail.classList.toggle('hidden');
            if (nowHidden) openPlanSections.delete(id); else openPlanSections.add(id);
            if (chevron) chevron.style.transform = nowHidden ? '' : 'rotate(180deg)';
        };

        // ── Tab switching ──────────────────────────────────────────
        window.switchTab = (tab) => {
            const base = 'flex-1 py-2 text-sm font-semibold rounded-lg transition-all';
            ['today', 'plan', 'progress'].forEach(t => {
                document.getElementById(`tab-${t}`).classList.toggle('hidden', tab !== t);
                document.getElementById(`tab-btn-${t}`).className = `${base} ${tab === t ? 'bg-white shadow-sm text-slate-800' : 'text-slate-500'}`;
            });
        };

        // ── Today Tab ─────────────────────────────────────────────
        const workoutLabel = entry => escapeHtml(workoutOptionsById.get(entry.optionId)?.name ?? 'Workout');
        const macroText = m => [`${m.cal} cal`, m.protein ? `${m.protein}g protein` : '', m.fiber ? `${m.fiber}g fiber` : ''].filter(Boolean).join(' · ');
        const optionName = id => optionsById.get(id)?.name ?? 'Deleted option';
        const btnBase = 'px-2.5 py-1.5 rounded-lg border-2 text-xs font-semibold transition-colors whitespace-nowrap';
        const eatTime = l => getLogDate(l.timestamp).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });

        // Buttons for the options offered at a slot, plus "+ New" (and "✗ Off plan" for main meals).
        // `date` is set when adding to a past day from the day details; otherwise it's today.
        function optionButtons(slot, date = '') {
            const d = date ? `,'${date}'` : '';
            // "Something else" is for unplanned food: no suggestions, just a way to record it.
            if (slot === 'Extra') return `<button onclick="openOptionForm('Extra',false${d})" class="${btnBase} border-dashed border-slate-300 text-slate-500 hover:text-slate-700">+ Log something</button>`;
            const btns = optionsForSlot(slot, currentOptions, currentEats).map(o =>
                `<button onclick="logEat('${slot}','${o.id}',null${d})" class="${btnBase} border-slate-200 text-slate-500 hover:border-emerald-300 hover:text-emerald-600">✓ ${escapeHtml(o.name)}</button>`);
            btns.push(`<button onclick="openOptionForm('${slot}',true${d})" class="${btnBase} border-dashed border-slate-300 text-slate-400 hover:text-slate-600">+ New</button>`);
            if (MEAL_SLOTS.includes(slot)) btns.push(`<button onclick="openOptionForm('${slot}',false${d})" class="${btnBase} border-slate-200 text-slate-500 hover:border-red-300 hover:text-red-500">✗ Off plan</button>`);
            return btns.join('');
        }

        function optionFormHtml() {
            const f = optionForm;
            const o = f.editId ? optionsById.get(f.editId) : null;
            const onPlan = o?.onPlan ?? f.onPlan ?? true;
            const meals  = o?.meals ?? f.meals ?? [];
            const field = (id, label, type, value, attrs = '') =>
                `<label class="block"><span class="text-[11px] text-slate-500">${label}</span>
                    <input id="${id}" type="${type}" value="${value ?? ''}" ${attrs} class="w-full p-1.5 border border-slate-300 rounded-lg bg-white text-sm focus:outline-none focus:ring-2 focus:ring-emerald-300"></label>`;
            const mealBoxes = SLOT_NAMES.map(m =>
                `<label class="inline-flex items-center gap-1 text-xs text-slate-600"><input id="of_meal_${m}" type="checkbox" ${meals.includes(m) ? 'checked' : ''}> ${m}</label>`).join('');
            const title = (o ? `Edit ${escapeHtml(o.name)}` : f.slot === 'Extra' ? 'Something else' : `New option${f.slot ? ` · ${f.slot}` : ''}`) + (f.date ? ` · ${shortDate(f.date)}` : '');
            return `<div class="p-3 ${onPlan ? 'bg-emerald-50 border-emerald-200' : 'bg-orange-50 border-orange-200'} border rounded-xl space-y-2">
                <p class="text-xs font-bold ${onPlan ? 'text-emerald-700' : 'text-orange-700'} uppercase tracking-wide">${title}</p>
                ${field('of_name', 'What is it?', 'text', escapeHtml(o?.name ?? ''), `placeholder="${onPlan ? 'e.g. Veggie sandwich' : 'e.g. Pizza, 2 slices'}" autocomplete="off"${f.mode === 'log' ? ' oninput="suggestOptions(this.value)"' : ''}`)}
                ${f.mode === 'log' ? '<div id="of_suggest" class="space-y-1"></div>' : ''}
                <div class="grid grid-cols-3 gap-2">
                    ${field('of_cal', 'Calories', 'number', o?.cal, 'min="0"')}
                    ${field('of_protein', 'Protein (g)', 'number', o?.protein, 'min="0"')}
                    ${field('of_fiber', 'Fiber (g)', 'number', o?.fiber, 'min="0" step="0.5"')}
                </div>
                <label class="flex items-center gap-2 text-xs text-slate-600"><input id="of_onplan" type="checkbox" ${onPlan ? 'checked' : ''}> Counts as on plan</label>
                <div>
                    <p class="text-[11px] text-slate-500 mb-1">Offer it at <span class="text-slate-400">(none checked = any meal)</span></p>
                    <div class="flex flex-wrap gap-x-3 gap-y-1">${mealBoxes}</div>
                </div>
                ${o ? `<p class="text-[11px] text-slate-400">Changes apply to every day you logged it.</p>` : ''}
                <div class="flex gap-2 pt-1">
                    <button onclick="submitOptionForm()" class="flex-1 py-1.5 ${onPlan ? 'bg-emerald-500 hover:bg-emerald-600' : 'bg-orange-500 hover:bg-orange-600'} text-white text-xs font-semibold rounded-lg">${f.mode === 'log' ? 'Save & log' : 'Save'}</button>
                    <button onclick="closeOptionForm()" class="flex-1 py-1.5 border border-slate-200 text-slate-500 text-xs rounded-lg hover:bg-slate-100">Cancel</button>
                </div>
            </div>`;
        }

        function completedItem(label, value, success, actionFn, actionLabel = 'Edit') {
            const bg   = success ? 'bg-emerald-50 border-emerald-100' : 'bg-orange-50 border-orange-100';
            const icon = success ? '✓' : '✗';
            const ic   = success ? 'text-emerald-500' : 'text-orange-500';
            const vc   = success ? 'text-slate-500'   : 'text-orange-600';
            const editBtn = actionFn ? `<button onclick="${actionFn}" class="text-[11px] text-slate-400 hover:text-slate-600 shrink-0 px-1 transition-colors">${actionLabel}</button>` : '';
            return `<div class="flex items-center gap-3 p-3 ${bg} rounded-xl border">
                <span class="${ic} text-sm font-bold w-4 shrink-0">${icon}</span>
                <p class="flex-1 text-sm font-medium text-slate-700">${label}</p>
                <p class="text-xs font-medium ${vc}">${value}</p>
                ${editBtn}
            </div>`;
        }

        function renderTodayStats(dateStr, tdee) {
            const el = document.getElementById('today-stats');
            if (!el) return;
            const { calsIn, proteinIn, fiberIn } = calcDayTotals(dateStr);
            if (calsIn === 0 && proteinIn === 0) { el.innerHTML = ''; return; }
            const net      = calsIn - tdee;
            const netLabel = fmtNet(net);
            const calColor = net <= 0 ? 'text-emerald-600' : 'text-rose-500';
            const calBar   = net <= 0 ? 'bg-emerald-400' : 'bg-rose-400';
            el.innerHTML = `
                <div class="bg-white p-4 rounded-xl border border-slate-200 shadow-sm space-y-3">
                    <div>
                        <div class="flex justify-between text-xs mb-1">
                            <span class="text-slate-500 font-medium">Calories <span class="font-bold text-slate-700">${calsIn}</span> / ${tdee}</span>
                            <span class="font-semibold ${calColor}">${netLabel} cal</span>
                        </div>
                        ${progressBar(calsIn, tdee, calBar)}
                    </div>
                    ${goalBar('Protein', proteinIn, PROTEIN_TARGET)}
                    ${goalBar('Fiber', fiberIn, FIBER_TARGET)}
                </div>`;
        }

        function goalBar(label, value, target) {
            const met = value >= target;
            return `<div>
                        <div class="flex justify-between text-xs mb-1">
                            <span class="text-slate-500 font-medium">${label} <span class="font-bold text-slate-700">${value}g</span> / ~${target}g</span>
                            <span class="font-semibold ${met ? 'text-emerald-600' : 'text-amber-500'}">${met ? 'Goal met!' : `${target - value}g to go`}</span>
                        </div>
                        ${progressBar(value, target, met ? 'bg-emerald-400' : 'bg-amber-400')}
                    </div>`;
        }

        function renderWeeklySummary() {
            const el = document.getElementById('weekly-summary');
            if (!el) return;
            const now   = new Date();
            const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
            // Week: Sun–Sat containing today
            const weekStart = new Date(today); weekStart.setDate(today.getDate() - today.getDay());
            const days = Array.from({length: 7}, (_, i) => { const d = new Date(weekStart); d.setDate(weekStart.getDate() + i); return d; });
            const weekDates = new Set(days.map(ymd));
            // Meal adherence
            let mealsOnPlan = 0, mealsLogged = 0;
            currentEats.filter(l => weekDates.has(l.date) && MEAL_SLOTS.includes(l.slot)).forEach(l => { mealsLogged++; if (optionsById.get(l.optionId)?.onPlan !== false) mealsOnPlan++; });
            // Avg deficit + avg protein
            const dailyNets = [], dailyProteins = [], dailyFibers = [];
            days.forEach(d => {
                if (d > today) return;
                const { calsIn, proteinIn, fiberIn } = calcDayTotals(ymd(d));
                if (calsIn === 0 && proteinIn === 0) return;
                if (calsIn > 0) dailyNets.push(calsIn - getActualTDEE(ymd(d)));
                if (proteinIn > 0) dailyProteins.push(proteinIn);
                dailyFibers.push(fiberIn);
            });
            const avgNet = average(dailyNets);
            const avgProtein = average(dailyProteins);
            const avgFiber = average(dailyFibers);
            // Protein streak (consecutive days at target going back from today)
            let proteinStreak = 0;
            const checkDate = new Date(today);
            for (let i = 0; i < 365; i++) {
                const { proteinIn } = calcDayTotals(ymd(checkDate));
                if (proteinIn < PROTEIN_TARGET) break;
                proteinStreak++;
                checkDate.setDate(checkDate.getDate() - 1);
            }
            // Workouts
            const wLogs = workoutEntries.filter(e => weekDates.has(e.date));
            const wCounts = new Map();
            wLogs.forEach(e => { const n = workoutOptionsById.get(e.optionId)?.name ?? 'Workout'; wCounts.set(n, (wCounts.get(n) ?? 0) + 1); });
            const wSummary = [...wCounts].map(([n, c]) => `${c}× ${escapeHtml(n)}`).join(' · ');
            // Sleep
            const sleepLogs = currentLogs.filter(l => l.type === 'sleep' && weekDates.has(l.date));
            const avgSleep = sleepLogs.length ? (sleepLogs.reduce((s,l)=>s+l.hours,0)/sleepLogs.length).toFixed(1) : null;
            if (mealsLogged === 0 && wLogs.length === 0 && !avgSleep) { el.innerHTML = ''; return; }
            const netColor = avgNet == null ? 'text-slate-400' : avgNet <= 0 ? 'text-emerald-600' : 'text-rose-500';
            const netLabel = avgNet == null ? '—' : fmtNet(avgNet) + ' cal';
            const streakColor = proteinStreak >= 3 ? 'text-emerald-600' : 'text-slate-800';
            const tile = (label, val, sub, valColor) => `
                <div class="bg-slate-50 rounded-xl p-3 border border-slate-100 flex flex-col">
                    <span class="text-[10px] font-bold text-slate-400 uppercase tracking-wider leading-tight">${label}</span>
                    <span class="text-lg font-black ${valColor || 'text-slate-800'} mt-0.5">${val}</span>
                    ${sub ? `<span class="text-[10px] text-slate-400 mt-0.5">${sub}</span>` : ''}
                </div>`;
            const weekLabel = `${days[0].toLocaleDateString('en-US',{month:'short',day:'numeric'})} – ${days[6].toLocaleDateString('en-US',{month:'short',day:'numeric'})}`;
            el.innerHTML = `
                <section class="bg-white p-5 rounded-xl border border-slate-200 shadow-sm">
                    <h2 class="text-lg font-semibold text-slate-800 mb-1">This Week</h2>
                    <p class="text-xs text-slate-400 mb-4">${weekLabel}</p>
                    <div class="grid grid-cols-2 gap-2 mb-2">
                        ${tile('Meals on plan', mealsLogged ? `${mealsOnPlan}/${mealsLogged}` : '—', mealsLogged ? `${Math.round(mealsOnPlan/mealsLogged*100)}% adherence` : 'nothing logged')}
                        <div class="bg-slate-50 rounded-xl p-3 border border-slate-100 flex flex-col">
                            <span class="text-[10px] font-bold text-slate-400 uppercase tracking-wider leading-tight">Avg deficit</span>
                            <span class="text-lg font-black ${netColor} mt-0.5">${netLabel}</span>
                            <span class="text-[10px] text-slate-400 mt-0.5">${dailyNets.length} days tracked</span>
                        </div>
                        ${tile('Avg protein', avgProtein ? `${avgProtein}g` : '—', avgProtein ? `${dailyProteins.length} days tracked` : 'nothing logged')}
                        ${tile('Avg fiber', avgFiber != null ? `${avgFiber}g` : '—', avgFiber != null ? `target ${FIBER_TARGET}g` : 'nothing logged', avgFiber >= FIBER_TARGET ? 'text-emerald-600' : null)}
                        ${tile('Protein streak', proteinStreak ? `${proteinStreak}d` : '—', proteinStreak ? `≥${PROTEIN_TARGET}g days in a row` : 'no streak yet', streakColor)}
                        ${tile('Workouts', wLogs.length ? `${wLogs.length} day${wLogs.length === 1 ? '' : 's'}` : '—', wLogs.length ? wSummary : 'nothing logged')}
                        ${tile('Avg sleep', avgSleep ? `${avgSleep} hrs` : '—', avgSleep ? `${sleepLogs.length} nights` : 'nothing logged')}
                    </div>
                </section>`;
        }

        // Today's lift: every active exercise, prefilled from what you did last time.
        function renderLiftForm() {
            const today = todayStr();
            const inp = (ex, field, val, skipped) => {
                const key = `${ex.id}_${field}`;
                return `<input type="number" id="lf_${key}" value="${liftFormValues[key] ?? val ?? ''}" min="0" step="${field === 'dur' || field === 'dist' || field === 'weight' ? '0.5' : '1'}"
                    placeholder="${field === 'weight' ? 'lb' : ''}" oninput="liftFormValues['${key}']=this.value" ${skipped ? 'disabled' : ''}
                    class="${field === 'weight' ? 'w-14' : 'w-11'} text-xs text-center border border-slate-200 rounded-md px-1 py-1 focus:outline-none focus:ring-1 focus:ring-emerald-400 disabled:bg-slate-50">`;
            };
            const sep = { sets: '', reps: '×', weight: '@', dur: '×', dist: '' };
            const weightLb = currentWeight();
            const rows = exercisesFor(workoutOptionsById.get(liftForm.optionId)).map(ex => {
                const vals = prefill(ex, exerciseLogs, today);
                const fields = EXERCISE_KINDS[ex.kind].fields;
                const skipped = liftSkips.has(ex.id);
                const detail = fields.map(f => `${sep[f] ? `<span class="text-xs text-slate-400">${sep[f]}</span>` : ''}${inp(ex, f, vals[f], skipped)}${f === 'sets' && fields.length > 1 ? '' : ['weight', 'dur', 'dist'].includes(f) ? `<span class="text-xs text-slate-400">${FIELD_UNITS[f]}</span>` : ''}`).join(' ');
                const last = lastSession(ex.id, exerciseLogs, today);
                return `<div>
                    <div class="flex items-center gap-1.5 ${skipped ? 'opacity-40' : ''}">
                        <span class="text-xs font-medium text-slate-700 w-28 shrink-0 ${skipped ? 'line-through' : ''}">${escapeHtml(ex.name)}</span>
                        ${detail}
                    </div>
                    <div class="flex items-center justify-between ml-[7.4rem]">
                        <p class="text-[10px] text-slate-400">${skipped ? 'skipped today' : `${last ? `last: ${exerciseText(ex.kind, last)} · ${shortDate(last.date)}` : 'first time'} · ~${exerciseBurn(ex, vals, weightLb)} cal`}</p>
                        <button onclick="toggleSkip('${ex.id}')" class="text-[10px] font-semibold ${skipped ? 'text-emerald-600' : 'text-slate-400 hover:text-rose-500'}">${skipped ? 'Undo skip' : 'Skip'}</button>
                    </div>
                </div>`;
            }).join('');
            return `<div class="p-3 bg-white border border-slate-200 shadow-sm rounded-xl">
                <div class="flex items-center justify-between mb-3">
                    <p class="text-sm font-semibold text-slate-800">Today's ${escapeHtml(workoutOptionsById.get(liftForm.optionId)?.name ?? 'Lift')}</p>
                    <button onclick="closeLiftForm()" class="text-xs text-slate-400 hover:text-slate-600 transition-colors">Cancel</button>
                </div>
                <div class="space-y-2 mb-3">${rows}</div>
                <button onclick="saveLift()" class="w-full py-2 bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold rounded-lg transition-colors">Log Workout</button>
            </div>`;
        }

        function renderTodayTab() {
            const now        = new Date();
            const hour       = now.getHours();
            const dateStr    = todayStr();
            const todayStart = new Date(now.getFullYear(), now.getMonth(), now.getDate());

            // Date/time header
            const DAYS   = ['Sunday','Monday','Tuesday','Wednesday','Thursday','Friday','Saturday'];
            const MONTHS = ['January','February','March','April','May','June','July','August','September','October','November','December'];
            const timeStr = now.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
            document.getElementById('today-header').innerHTML = `
                <div class="flex justify-between items-center">
                    <div>
                        <p class="text-xl font-bold text-slate-900">${DAYS[now.getDay()]}</p>
                        <p class="text-sm text-slate-500">${MONTHS[now.getMonth()]} ${now.getDate()}</p>
                    </div>
                    <p class="text-3xl font-mono font-bold text-primary">${timeStr}</p>
                </div>`;

            const fmt    = h => `${h % 12 || 12}${h < 12 ? 'am' : 'pm'}`;
            const active = [], future = [], done = [];

            // ── Sleep — morning until logged or noon ──
            const sleepLogged = currentLogs.find(l => l.type === 'sleep' && l.date === dateStr);
            if (sleepLogged) {
                const sleepOk = sleepLogged.hours >= 7;
                done.push(completedItem('Sleep', `${sleepLogged.hours} hrs${sleepOk ? '' : ' ⚠ under 7h'}`, sleepOk, `undoLog('sleep_logs','${sleepLogged.id}')`, 'Undo'));
            } else {
                const sleepCard = `
                    <div class="flex items-center gap-3 p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
                        <div class="flex-1 min-w-0">
                            <p class="text-sm font-semibold text-slate-800">Sleep</p>
                            <p class="text-xs text-slate-400">Hours last night</p>
                        </div>
                        <input type="number" id="sleepInput" min="0" max="24" step="0.1" placeholder="hrs" aria-label="Hours slept"
                            class="w-16 p-2 border border-slate-300 rounded-lg bg-slate-50 text-center text-sm focus:outline-none focus:ring-2 focus:ring-blue-400">
                        <button onclick="saveSleepLog()" class="px-3 py-2 bg-blue-500 hover:bg-blue-600 text-white text-sm font-medium rounded-lg transition-colors">Save</button>
                    </div>`;
                if (hour < 12) active.push(sleepCard); else future.push(sleepCard);
            }

            // ── Weight — morning until logged or noon ──
            const weightLogged = currentLogs.find(l => l.type === 'weight' && l.date === dateStr);
            if (weightLogged) {
                done.push(completedItem('Weigh In', `${weightLogged.weight} lbs`, true, `undoLog('weight_logs','${weightLogged.id}')`, 'Undo'));
            } else {
                const weightCard = `
                    <div class="flex items-center gap-3 p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
                        <div class="flex-1 min-w-0">
                            <p class="text-sm font-semibold text-slate-800">Weigh In</p>
                            <p class="text-xs text-slate-400">Daily weight</p>
                        </div>
                        <input type="number" id="weightInput" min="0" step="0.1" placeholder="lbs" aria-label="Weight in lbs"
                            class="w-20 p-2 border border-slate-300 rounded-lg bg-slate-50 text-center text-sm focus:outline-none focus:ring-2 focus:ring-purple-400">
                        <button onclick="saveWeightLog()" class="px-3 py-2 bg-purple-500 hover:bg-purple-600 text-white text-sm font-medium rounded-lg transition-colors">Save</button>
                    </div>`;
                if (hour < 12) active.push(weightCard); else future.push(weightCard);
            }

            if (!dataReady) {
                active.push(`<div class="p-4 bg-white border border-slate-200 rounded-xl text-sm text-slate-400 text-center">${SPINNER} <span class="ml-1">Loading meals and workouts…</span></div>`);
            } else {
            // ── Food — one card per slot; each log points at an option ──
            const todaysEats = currentEats.filter(l => l.date === dateStr).sort((a, b) => getMillis(a.timestamp) - getMillis(b.timestamp));
            for (const slot of SLOTS) {
                const logged = todaysEats.filter(l => l.slot === slot.name);
                logged.forEach((l, i) => {
                    const o = optionsById.get(l.optionId);
                    const label = slot.name === 'Snack' ? `Snack ${i + 1}` : slot.name;
                    done.push(completedItem(label, `${escapeHtml(optionName(l.optionId))} · ${o?.cal ?? 0} cal`, o?.onPlan !== false, `undoLog('eat_logs','${l.id}')`, 'Undo'));
                });
                if (logged.length >= slot.max) continue;
                const timed    = slot.start != null;
                const isActive = !timed || hour >= slot.start;
                const title    = slot.name === 'Snack' ? `Snack ${logged.length + 1}` : slot.name === 'Extra' ? 'Something else' : slot.name;
                const sub      = timed ? `${fmt(slot.start)}–${fmt(slot.end)}` : slot.name === 'Extra' ? 'Unplanned food or drinks' : '';
                const body     = optionForm?.mode === 'log' && !optionForm.date && optionForm.slot === slot.name
                    ? optionFormHtml()
                    : `<div class="flex flex-wrap gap-2">${optionButtons(slot.name)}</div>`;
                (isActive ? active : future).push(`
                    <div class="p-3 border rounded-xl ${isActive ? 'bg-white border-slate-200 shadow-sm' : 'bg-slate-50 border-slate-200'}">
                        <div class="mb-2">
                            <p class="text-sm font-semibold ${isActive ? 'text-slate-800' : 'text-slate-600'}">${title}</p>
                            ${sub ? `<p class="text-xs text-slate-400">${sub}</p>` : ''}
                        </div>
                        ${body}
                    </div>`);
            }

            // ── Workout — one per day, picked from workout options ──
            const workoutEntry = findWorkout(dateStr);
            if (liftForm) {
                (hour >= 17 ? active : future).push(renderLiftForm());
            } else if (workoutEntry) {
                const isLift = exercisesFor(workoutOptionsById.get(workoutEntry.optionId)).length > 0;
                const lifted = exerciseLogs.filter(l => l.date === dateStr).length;
                const burned = burnOf(dateStr).exercise;
                done.push(completedItem('Workout', `${workoutLabel(workoutEntry)}${isLift && lifted ? ` · ${lifted} exercise${lifted === 1 ? '' : 's'}` : ''}${burned ? ` · ~${burned} cal` : ''}`, true,
                    isLift ? `editLift()` : `undoWorkout('${dateStr}')`, isLift ? 'Edit' : 'Undo'));
            } else {
                const btns = workoutOptions.filter(o => !o.archived).map(o =>
                    `<button onclick="${exercisesFor(o).length ? `openLiftForm('${o.id}')` : `logWorkout('${o.id}')`}" class="flex-1 py-1.5 rounded-lg border-2 border-slate-200 text-xs font-semibold text-slate-500 hover:border-emerald-300 hover:text-emerald-600 transition-colors">${escapeHtml(o.name)}</button>`).join('');
                (hour >= 17 ? active : future).push(`<div class="p-3 bg-white border border-slate-200 shadow-sm rounded-xl">
                    <p class="text-sm font-semibold text-slate-800 mb-2">Workout</p>
                    <div class="flex gap-2">${btns || '<p class="text-xs text-slate-400">No workout options yet.</p>'}</div>
                </div>`);
            }
            }

            // Build Up Next: active items then "Later today" divider + future previews
            const divider = `
                <div class="flex items-center gap-2 my-1 pt-1">
                    <div class="flex-1 h-px bg-slate-200"></div>
                    <span class="text-[10px] font-bold text-slate-400 uppercase tracking-wider px-1">Later today</span>
                    <div class="flex-1 h-px bg-slate-200"></div>
                </div>`;
            let upNextHtml = active.join('');
            if (future.length) upNextHtml += divider + future.join('');
            if (!upNextHtml)   upNextHtml = '<p class="text-sm text-slate-400 italic text-center py-6">All done for today!</p>';

            preserveInputs(document.getElementById('tab-today'), () => {
                document.getElementById('upnext-list').innerHTML    = upNextHtml;
                document.getElementById('completed-list').innerHTML = done.join('');
                document.getElementById('completed-section').classList.toggle('hidden', done.length === 0);
            });
            const typedName = document.getElementById('of_name')?.value;
            if (typedName && optionForm?.mode === 'log' && !optionForm.date) suggestOptions(typedName);

            renderTodayStats(dateStr, getActualTDEE(dateStr));
        }

        // Re-rendering replaces inputs; carry over anything typed (and checkbox states) by element id.
        function preserveInputs(container, render) {
            const saved = [...(container?.querySelectorAll('input[id]') ?? [])]
                .map(el => [el.id, el.type === 'checkbox' ? el.checked : el.value]);
            render();
            for (const [id, v] of saved) {
                const el = document.getElementById(id);
                if (!el) continue;
                if (el.type === 'checkbox') el.checked = v;
                else if (v !== '') el.value = v;
            }
        }

        // ── Plan tab: meal options ──
        // Options are grouped by where they're offered ("Breakfast", "Snack", "Breakfast · Snack", "Any meal").
        function renderPlanTab() {
            const el = document.getElementById('plan-meals');
            if (!el) return;
            if (!dataReady) { el.innerHTML = `<p class="text-sm text-slate-400 text-center py-4">${SPINNER} <span class="ml-1">Loading…</span></p>`; return; }
            const fmtRange = ([a, b], unit) => a === b ? `${a.toLocaleString('en-US')}${unit}` : `${a.toLocaleString('en-US')}–${b.toLocaleString('en-US')}${unit}`;
            const action = (onclick, label, hover) => `<button onclick="${onclick}" class="text-[11px] text-slate-400 ${hover} transition-colors">${label}</button>`;
            const used = new Set(currentEats.map(l => l.optionId));
            const OFF_PLAN = 'Off plan · not suggested';
            const groupKey = o => !o.onPlan ? OFF_PLAN : o.meals?.length ? SLOT_NAMES.filter(m => o.meals.includes(m)).join(' · ') : 'Any meal';
            const groupOrder = k => k === OFF_PLAN ? 100 : k === 'Any meal' ? 99 : SLOT_NAMES.indexOf(k.split(' · ')[0]) * 10 + k.split(' · ').length;

            const row = o => {
                const actions = o.archived
                    ? action(`setArchived('${o.id}',false)`, 'Restore', 'hover:text-emerald-600')
                    : action(`setArchived('${o.id}',true)`, 'Archive', 'hover:text-rose-500');
                const del = used.has(o.id) ? '' : action(`deleteOption('${o.id}')`, 'Delete', 'hover:text-rose-500');
                const form = optionForm?.mode === 'plan' && optionForm.editId === o.id ? `<div class="mt-2">${optionFormHtml()}</div>` : '';
                return `<div>
                    <div class="flex items-start justify-between gap-3">
                        <div class="min-w-0">
                            <p class="text-xs text-slate-700">${escapeHtml(o.name)}${o.onPlan ? '' : ' <span class="text-[10px] font-semibold text-orange-500">off plan</span>'}</p>
                            <p class="text-[11px] text-slate-400">${macroText(macrosOf(o))}</p>
                        </div>
                        <div class="flex gap-2 shrink-0 pt-0.5">${action(`openPlanOptionForm('${o.id}')`, 'Edit', 'hover:text-indigo-600')}${actions}${del}</div>
                    </div>${form}
                </div>`;
            };
            const section = (id, title, summary, inner) => {
                const open = openPlanSections.has(id);
                return `<div class="border border-slate-100 rounded-xl overflow-hidden">
                    <button onclick="togglePlan('${id}')" class="w-full flex justify-between items-center p-3 text-left hover:bg-slate-50 transition-colors">
                        <span class="text-sm font-semibold text-slate-800">${title}</span>
                        <div class="flex items-center gap-2 shrink-0 ml-3">
                            <span class="text-xs text-slate-400">${summary}</span>
                            <span id="plan-chevron-${id}" class="text-slate-300 text-[10px] transition-transform duration-200" style="transform:${open ? 'rotate(180deg)' : 'none'}">▼</span>
                        </div>
                    </button>
                    <div id="plan-detail-${id}" class="${open ? '' : 'hidden'} px-3 pb-3 pt-2 border-t border-slate-100 bg-slate-50/50 space-y-2">${inner}</div>
                </div>`;
            };

            const active = currentOptions.filter(o => !o.archived);
            const groups = new Map();
            for (const o of [...active].sort((a, b) => Number(b.onPlan) - Number(a.onPlan) || a.name.localeCompare(b.name))) {
                const k = groupKey(o);
                if (!groups.has(k)) groups.set(k, []);
                groups.get(k).push(o);
            }
            const sections = [...groups.entries()].sort(([a], [b]) => groupOrder(a) - groupOrder(b)).map(([k, opts]) => {
                const onPlan = opts.filter(o => o.onPlan).map(o => o.cal);
                const summary = opts.length === 1 ? `~${macroText(macrosOf(opts[0]))}`
                    : `${opts.length} options${onPlan.length ? ` · ${fmtRange([Math.min(...onPlan), Math.max(...onPlan)], ' cal')}` : ''}`;
                const note = MEAL_NOTES[k] ? `<p class="text-[11px] text-slate-500">${MEAL_NOTES[k]}</p>` : '';
                return section(`g-${k.replace(/[^A-Za-z]/g, '')}`, k, summary, note + opts.map(row).join(''));
            });

            const archived = currentOptions.filter(o => o.archived).sort((a, b) => a.name.localeCompare(b.name));
            if (archived.length) sections.push(section('archived', 'Archived', `${archived.length} not offered`,
                `<p class="text-[11px] text-slate-400">Kept so past days still add up. Restore one to offer it again.</p>` + archived.map(row).join('')));

            const addForm = optionForm?.mode === 'plan' && !optionForm.editId
                ? optionFormHtml()
                : `<button onclick="openPlanOptionForm()" class="w-full py-2 border-2 border-dashed border-slate-200 rounded-xl text-xs font-semibold text-slate-500 hover:text-emerald-600 hover:border-emerald-300">+ Add option</button>`;

            const r = planRange(currentOptions);
            preserveInputs(el, () => {
                el.innerHTML = (sections.length ? sections.join('') : '<p class="text-xs text-slate-400 italic">No options yet.</p>') + addForm + `
                    <div class="bg-slate-50 rounded-xl p-3 border border-slate-200">
                        <div class="flex justify-between items-center">
                            <span class="text-sm font-bold text-slate-800">Daily total <span class="text-xs font-normal text-slate-400">(min–max: 3 meals + 2 snacks, on plan)</span></span>
                            <div class="text-right shrink-0 ml-3">
                                <span class="text-sm font-bold text-slate-800">${fmtRange(r.cal, ' cal')}</span>
                                <span class="text-xs text-slate-500 block">${fmtRange(r.protein, 'g protein')}</span>
                                <span class="text-xs text-slate-500 block">${fmtRange(r.fiber, 'g fiber')}</span>
                            </div>
                        </div>
                    </div>`;
            });
            const goal = document.getElementById('goal-cal-range');
            if (goal && currentOptions.length) goal.textContent = fmtRange(r.cal, '');
        }

        // ── Plan tab: workouts ──
        const openHistory = new Set();
        window.toggleHistory = id => { openHistory.has(id) ? openHistory.delete(id) : openHistory.add(id); renderPlanWorkouts(); };

        function workoutFormHtml() {
            const f = workoutForm;
            const isEx = f.type === 'exercise';
            const o = f.editId ? (isEx ? exercisesById : workoutOptionsById).get(f.editId) : null;
            const field = (id, label, type, value, attrs = '') =>
                `<label class="block"><span class="text-[11px] text-slate-500">${label}</span>
                    <input id="${id}" type="${type}" value="${value ?? ''}" ${attrs} class="w-full p-1.5 border border-slate-300 rounded-lg bg-white text-sm focus:outline-none focus:ring-2 focus:ring-indigo-300"></label>`;
            const select = (id, label, options, selected, attrs = '') => `<label class="block"><span class="text-[11px] text-slate-500">${label}</span>
                <select id="${id}" ${attrs} class="w-full p-1.5 border border-slate-300 rounded-lg bg-white text-sm">${options.map(([v, l]) =>
                    `<option value="${v}" ${v === selected ? 'selected' : ''}>${l}</option>`).join('')}</select></label>`;
            const kind = f.kind ?? o?.kind ?? 'weight';
            const exerciseFields = `
                ${select('wf_kind', 'Tracks', Object.entries(EXERCISE_KINDS).map(([k, v]) => [k, `${v.label} (${v.fields.map(x => FIELD_UNITS[x]).join(', ')})`]), kind, 'onchange="changeExerciseKind(this.value)"')}
                ${select('wf_intensity', 'Effort (for calories burned)', intensitiesFor(kind).map(i => [i, INTENSITIES[i].label]), intensityOf({ kind, intensity: o?.intensity }))}`;
            return `<div class="p-3 bg-indigo-50 border border-indigo-200 rounded-xl space-y-2">
                <p class="text-xs font-bold text-indigo-700 uppercase tracking-wide">${o ? `Edit ${escapeHtml(o.name)}` : isEx ? 'New exercise' : 'New workout'}</p>
                ${field('wf_name', 'Name', 'text', escapeHtml(o?.name ?? ''))}
                ${isEx ? exerciseFields : field('wf_burn', 'Typical extra calories (used when no exercises are logged)', 'number', o ? optionBurn(o) : '', 'min="0"')}
                ${field('wf_note', 'Note', 'text', escapeHtml(o?.note ?? ''), 'placeholder="optional"')}
                ${o ? `<p class="text-[11px] text-slate-400">Changes apply to every day you logged it.</p>` : ''}
                <div class="flex gap-2 pt-1">
                    <button onclick="submitWorkoutForm()" class="flex-1 py-1.5 bg-indigo-500 hover:bg-indigo-600 text-white text-xs font-semibold rounded-lg">Save</button>
                    <button onclick="closeWorkoutForm()" class="flex-1 py-1.5 border border-slate-200 text-slate-500 text-xs rounded-lg hover:bg-slate-100">Cancel</button>
                </div>
            </div>`;
        }
        // Effort choices depend on the kind (distance has paces), so switching kind redraws the form.
        window.changeExerciseKind = kind => { if (workoutForm) { workoutForm.kind = kind; renderPlanWorkouts(); } };

        function renderPlanWorkouts() {
            const el = document.getElementById('plan-workouts');
            if (!el) return;
            if (!dataReady) { el.innerHTML = `<p class="text-sm text-slate-400 text-center py-4">${SPINNER} <span class="ml-1">Loading…</span></p>`; return; }
            const weightLb = currentWeight();
            const btn = (onclick, label, hover = 'hover:text-indigo-600') => `<button onclick="${onclick}" class="text-[11px] text-slate-400 ${hover} transition-colors">${label}</button>`;
            const formFor = (type, id) => workoutForm?.type === type && workoutForm.editId === id ? `<div class="mt-2">${workoutFormHtml()}</div>` : '';
            const addBtn = (type, label, optionId = '') => workoutForm?.type === type && !workoutForm.editId && (workoutForm.optionId ?? '') === optionId ? workoutFormHtml()
                : `<button onclick="openWorkoutForm('${type}',null,'${optionId}')" class="w-full py-2 border-2 border-dashed border-slate-200 rounded-xl text-xs font-semibold text-slate-500 hover:text-indigo-600 hover:border-indigo-300">${label}</button>`;

            const exerciseRow = ex => {
                const now = prefill(ex, exerciseLogs);
                const history = exerciseHistory(ex.id, exerciseLogs);
                const historyHtml = openHistory.has(ex.id)
                    ? `<div class="mt-1 ml-2 pl-2 border-l border-slate-200 space-y-0.5">${history.length
                        ? history.map(l => `<p class="text-[11px] text-slate-500">${shortDate(l.date)} · ${exerciseText(ex.kind, l)}</p>`).join('')
                        : '<p class="text-[11px] text-slate-400">Nothing logged yet.</p>'}</div>` : '';
                return `<div>
                    <div class="flex items-start justify-between gap-3">
                        <div class="min-w-0">
                            <p class="text-xs text-slate-700">${escapeHtml(ex.name)} <span class="text-slate-500">· ${exerciseText(ex.kind, now) === 'done' ? 'not set yet' : exerciseText(ex.kind, now)}${ex.kind === 'weight' && now.weight == null ? ' · no weight yet' : ''} · ~${exerciseBurn(ex, now, weightLb)} cal</span></p>
                            ${ex.note ? `<p class="text-[11px] text-slate-400">${escapeHtml(ex.note)}</p>` : ''}
                        </div>
                        <div class="flex gap-2 shrink-0 pt-0.5">
                            ${btn(`toggleHistory('${ex.id}')`, `History (${history.length})`)}
                            ${btn(`openWorkoutForm('exercise','${ex.id}')`, 'Edit')}
                            ${btn(`archiveWorkoutThing('exercises','${ex.id}',true)`, 'Archive', 'hover:text-rose-500')}
                        </div>
                    </div>${historyHtml}${formFor('exercise', ex.id)}
                </div>`;
            };

            const cards = workoutOptions.filter(o => !o.archived).map(o => ({ o, burn: typicalBurn(o), exs: exercisesFor(o) })).sort((a, b) => b.burn - a.burn).map(({ o, burn, exs }) => `
                <div class="${exs.length ? 'bg-indigo-50 border-indigo-100' : 'bg-slate-50 border-slate-100'} border rounded-lg p-3">
                    <div class="flex justify-between items-baseline gap-2">
                        <p class="text-xs font-bold ${exs.length ? 'text-indigo-700' : 'text-slate-600'} uppercase tracking-wider">${escapeHtml(o.name)}</p>
                        <div class="flex items-baseline gap-2 shrink-0">
                            <span class="text-xs font-semibold ${exs.length ? 'text-indigo-500' : 'text-slate-500'}">~${burn.toLocaleString('en-US')} cal burned</span>
                            ${btn(`openWorkoutForm('workout','${o.id}')`, 'Edit')}
                            ${btn(`archiveWorkoutThing('workout_options','${o.id}',true)`, 'Archive', 'hover:text-rose-500')}
                        </div>
                    </div>
                    ${o.note ? `<p class="text-xs text-slate-600 mt-1">${escapeHtml(o.note)}</p>` : ''}
                    ${formFor('workout', o.id)}
                    <div class="mt-2 space-y-2">${exs.map(exerciseRow).join('')}${addBtn('exercise', '+ Add exercise', o.id)}</div>
                </div>`).join('');

            const archived = [...workoutOptions.filter(o => o.archived).map(o => ['workout_options', o]), ...exercises.filter(e => e.archived).map(e => ['exercises', e])];
            const archivedHtml = archived.length ? `<p class="text-[11px] text-slate-400">Archived: ${archived.map(([col, x]) =>
                `${escapeHtml(x.name)} ${btn(`archiveWorkoutThing('${col}','${x.id}',false)`, '(restore)', 'hover:text-emerald-600')}`).join(', ')}</p>` : '';
            const basis = `<p class="text-[11px] text-slate-400">Burn = resting ~${baseTdee(weightLb).toLocaleString('en-US')} cal at ${weightLb} lb + each exercise from your latest numbers. Logged days use what you actually did.</p>`;

            preserveInputs(el, () => { el.innerHTML = cards + addBtn('workout', '+ Add workout') + archivedHtml + basis; });
        }

        const rerenderWorkouts = () => { renderPlanWorkouts(); renderTodayTab(); };
        window.openWorkoutForm  = (type, editId, optionId) => { workoutForm = { type, editId: editId || undefined, optionId: optionId || undefined }; rerenderWorkouts(); };
        window.closeWorkoutForm = () => { workoutForm = null; rerenderWorkouts(); };
        window.archiveWorkoutThing = (col, id, archived) => currentUser && dbOp(() => setDoc(doc(db, col, id), { archived }, { merge: true }));

        window.submitWorkoutForm = async () => {
            const f = workoutForm;
            if (!f || !currentUser) return;
            const val  = id => document.getElementById(id)?.value.trim() ?? '';
            const name = val('wf_name');
            if (!name) return showToast('Give it a name.');
            const isEx = f.type === 'exercise';
            const col  = isEx ? 'exercises' : 'workout_options';
            const list = isEx ? exercises : workoutOptions;
            if (list.some(x => x.name.toLowerCase() === name.toLowerCase() && x.id !== f.editId)) return showToast(`"${name}" already exists`);
            const existing = f.editId ? list.find(x => x.id === f.editId) : null;
            let data;
            if (isEx) {
                const kind = val('wf_kind') || 'weight';
                data = { name, kind, intensity: intensityOf({ kind, intensity: val('wf_intensity') }), note: val('wf_note'),
                         order: existing?.order ?? Math.max(-1, ...exercises.map(e => e.order)) + 1, start: existing?.start ?? {}, archived: existing?.archived ?? false };
            } else {
                const burn = parseFloat(val('wf_burn') || '0');
                if (!isFinite(burn) || burn < 0) return showToast('Enter the typical extra calories (0 for none).');
                data = { name, burn, note: val('wf_note'), exerciseIds: existing ? exerciseIdsOf(existing, workoutOptions, exercises) : [], archived: existing?.archived ?? false };
            }
            data = { ...data, userId: currentUser.uid, timestamp: serverTimestamp() };
            let id = f.editId ?? `${currentUser.uid}_${isEx ? 'ex' : 'wopt'}_${slugify(name)}`;
            if (!f.editId && list.some(x => x.id === id)) id += `-${Date.now().toString(36)}`;
            const owner = isEx && !f.editId && f.optionId ? workoutOptionsById.get(f.optionId) : null;
            const ok = await dbOp(async () => {
                validateWrite(col, data);
                const batch = writeBatch(db);
                batch.set(doc(db, col, id), data);
                // A new exercise added under a workout joins that workout's list.
                if (owner) batch.set(doc(db, 'workout_options', owner.id), { exerciseIds: [...exerciseIdsOf(owner, workoutOptions, exercises), id] }, { merge: true });
                await batch.commit();
            });
            if (!ok) return;
            workoutForm = null;
            showToast(`${f.editId ? 'Updated' : 'Added'} ${name}`);
            rerenderWorkouts();
        };

        // ── App init ───────────────────────────────────────────────
        function initUI() {
            renderCalendar([]);
            updateMonthlySummary([]);
            renderWeightChart([]);
            renderTodayTab();
            renderPlanTab();
            renderPlanWorkouts();
            setInterval(() => renderTodayTab(), 60000);
            window.__appStarted = true;                        // tells the startup watchdog in index.html we're up
            try { sessionStorage.removeItem('awt_retried'); } catch (_) {}
        }

        window.undoLog = async (col, docId) => {
            try { await deleteDoc(doc(db, col, docId)); }
            catch(e) { showToast('DB Error: ' + e.message); }
        };

        // ── Workouts ──
        window.openLiftForm  = optionId => { liftForm = { optionId }; liftFormValues = {}; liftSkips = new Set(); renderTodayTab(); };
        window.closeLiftForm = () => { liftForm = null; liftFormValues = {}; liftSkips = new Set(); renderTodayTab(); };
        window.toggleSkip    = id => { liftSkips.has(id) ? liftSkips.delete(id) : liftSkips.add(id); renderTodayTab(); };
        // Reopens today's lift with what was saved; saving again overwrites today's logs, Cancel keeps them.
        window.editLift = () => {
            const date = todayStr();
            liftFormValues = {};
            for (const l of exerciseLogs.filter(l => l.date === date)) {
                for (const f of Object.keys(FIELD_UNITS)) if (l[f] != null) liftFormValues[`${l.exerciseId}_${f}`] = l[f];
            }
            // Exercises not logged today were skipped.
            const optionId = findWorkout(date)?.optionId;
            liftSkips = new Set(exercisesFor(workoutOptionsById.get(optionId)).filter(ex => !exerciseLogs.some(l => l.date === date && l.exerciseId === ex.id)).map(ex => ex.id));
            liftForm = { optionId };
            renderTodayTab();
        };

        window.saveLift = async () => {
            if (!currentUser || !liftForm) return;
            const date = todayStr();
            const read = (ex, f) => { const v = parseFloat(document.getElementById(`lf_${ex.id}_${f}`)?.value); return isFinite(v) && v >= 0 ? v : null; };
            const batch = writeBatch(db);
            const ok = await dbOp(async () => {
                const entry = { optionId: liftForm.optionId, date, userId: currentUser.uid, timestamp: serverTimestamp() };
                validateWrite('workout_entries', entry);
                batch.set(doc(db, 'workout_entries', workoutEntryId(currentUser.uid, date)), entry);
                for (const ex of exercisesFor(workoutOptionsById.get(liftForm.optionId))) {
                    const values = Object.fromEntries(EXERCISE_KINDS[ex.kind].fields.map(f => [f, read(ex, f)]).filter(([, v]) => v != null));
                    const ref = doc(db, 'exercise_logs', exerciseLogId(ex.id, date));
                    if (liftSkips.has(ex.id) || !Object.keys(values).length) { batch.delete(ref); continue; }
                    const log = { exerciseId: ex.id, date, ...values, userId: currentUser.uid, timestamp: serverTimestamp() };
                    validateWrite('exercise_logs', log);
                    batch.set(ref, log);
                }
                await batch.commit();
            });
            if (!ok) return;
            liftForm = null; liftFormValues = {}; liftSkips = new Set();
            showToast(`${workoutOptionsById.get(findWorkout(date)?.optionId)?.name ?? 'Workout'} logged`);
            renderTodayTab();
        };

        async function logWorkout(optionId, date) {
            if (!currentUser) return;
            const entry = { optionId, date, userId: currentUser.uid, timestamp: serverTimestamp() };
            await dbOp(async () => {
                validateWrite('workout_entries', entry);
                await setDoc(doc(db, 'workout_entries', workoutEntryId(currentUser.uid, date)), entry);
                showToast(`${workoutOptionsById.get(optionId)?.name ?? 'Workout'} logged`);
            });
        }
        window.logWorkout = optionId => logWorkout(optionId, todayStr());
        window.saveWorkoutForDate = (optionId, year, month, day) => logWorkout(optionId, dateKey(year, month, day));

        // Removes a day's workout and the exercises logged with it.
        window.undoWorkout = date => currentUser && dbOp(async () => {
            const batch = writeBatch(db);
            batch.delete(doc(db, 'workout_entries', workoutEntryId(currentUser.uid, date)));
            exerciseLogs.filter(l => l.date === date).forEach(l => batch.delete(doc(db, 'exercise_logs', l.id)));
            await batch.commit();
        });

        // ── Weight Trend Chart ────────────────────────────────────
        let weightChartInstance = null;
        function renderWeightChart(logs) {
            const canvas   = document.getElementById('weightChart');
            const emptyMsg = document.getElementById('weightChartEmpty');
            if (!canvas) return;

            // One entry per day (latest reading wins)
            const byDate = {};
            logs.filter(l => l.type === 'weight').forEach(l => {
                if (!byDate[l.date] || getMillis(l.timestamp) > getMillis(byDate[l.date].ts)) {
                    byDate[l.date] = { weight: l.weight, ts: l.timestamp };
                }
            });

            const labels  = Object.keys(byDate).sort().slice(-90); // last 90 days
            const weights = labels.map(k => byDate[k].weight);

            if (labels.length < 2) {
                canvas.style.display = 'none';
                emptyMsg.classList.remove('hidden');
                if (weightChartInstance) { weightChartInstance.destroy(); weightChartInstance = null; }
                return;
            }

            canvas.style.display = '';
            emptyMsg.classList.add('hidden');
            if (weightChartInstance) { weightChartInstance.destroy(); weightChartInstance = null; }

            const displayLabels = labels.map(l => parseDateKey(l).toLocaleDateString('en-US', { month: 'short', day: 'numeric' }));

            weightChartInstance = new Chart(canvas.getContext('2d'), {
                type: 'line',
                data: {
                    labels: displayLabels,
                    datasets: [{
                        data: weights,
                        borderColor: '#4f46e5',
                        backgroundColor: 'rgba(79,70,229,0.07)',
                        tension: 0.35,
                        fill: true,
                        pointRadius: labels.length > 30 ? 2 : 4,
                        pointHoverRadius: 6,
                        pointBackgroundColor: '#4f46e5',
                        borderWidth: 2
                    }]
                },
                options: {
                    responsive: true,
                    maintainAspectRatio: false,
                    interaction: { mode: 'index', intersect: false },
                    plugins: {
                        legend: { display: false },
                        tooltip: { callbacks: { label: c => `${c.parsed.y} lbs` } }
                    },
                    scales: {
                        x: {
                            grid: { display: false },
                            ticks: { font: { size: 10 }, maxTicksLimit: 7, maxRotation: 0 }
                        },
                        y: {
                            grid: { color: 'rgba(0,0,0,0.05)' },
                            ticks: { font: { size: 10 }, callback: v => `${v}` }
                        }
                    }
                }
            });
        }

        // ── Monthly Summary ────────────────────────────────────────
        function updateMonthlySummary(logs) {
            const year  = currentCalendarDate.getFullYear();
            const month = currentCalendarDate.getMonth();
            const grid  = document.getElementById('monthlyStatsGrid');
            const label = document.getElementById('statsMonthLabel');

            label.innerText = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' }).format(currentCalendarDate);

            let sleepTotal = 0, sleepCount = 0, weightTotal = 0, weightCount = 0;

            const monthPrefix = dateKey(year, month, 1).slice(0, 8);
            logs.forEach(log => {
                if (!log.date?.startsWith(monthPrefix)) return;
                if (log.type === 'sleep')          { sleepTotal  += log.hours;  sleepCount++;  }
                else if (log.type === 'weight')    { weightTotal += log.weight; weightCount++; }
            });
            const workoutDays = new Map(workoutOptions.filter(o => !o.archived).map(o => [o.id, 0]));
            workoutEntries.filter(e => e.date?.startsWith(monthPrefix)).forEach(e => workoutDays.set(e.optionId, (workoutDays.get(e.optionId) ?? 0) + 1));

            const stat = (lbl, val, unit) => `
                <div class="bg-slate-50 p-2 rounded-lg border border-slate-100 flex flex-col justify-center">
                    <p class="text-[9px] uppercase font-bold text-slate-400 leading-tight">${lbl}</p>
                    <p class="text-base sm:text-lg font-black text-slate-800">${val}<span class="text-[10px] ml-0.5 font-normal text-slate-500">${unit}</span></p>
                </div>`;

            const avgSleep  = sleepCount  ? (sleepTotal  / sleepCount).toFixed(1)  : '—';
            const avgWeight = weightCount ? (weightTotal / weightCount).toFixed(1) : '—';

            let html = '';
            for (const [id, n] of workoutDays) html += stat(escapeHtml(workoutOptionsById.get(id)?.name ?? 'Workout'), n || '—', n ? ' days' : '');
            html += stat('Avg Sleep',   avgSleep,  sleepCount  ? ' hrs' : '');
            html += stat('Avg Weight',  avgWeight, weightCount ? ' lbs' : '');
            grid.innerHTML = html;
        }

        // ── Realtime listeners ─────────────────────────────────────
        let unsubscribers = [];

        function setupRealtimeLogs() {
            unsubscribers.forEach(fn => fn());
            unsubscribers = [];

            let dietLogs = [], legacyDietLogs = [], sleepLogs = [], weightLogs = [], optionDocs = [], eatLogs = [];
            let workoutOptionDocs = [], entryDocs = [], exerciseDocs = [], exerciseLogDocs = [];
            let converted = null;          // null until meal_options has loaded, then true/false
            let workoutsConverted = null;  // same for workout_options
            let burnUpgraded = null;
            let exercisesLoaded = false;
            const refresh = () => {
                currentLogs = [...dietLogs, ...legacyDietLogs, ...sleepLogs, ...weightLogs]
                    .sort((a, b) => getMillis(b.timestamp) - getMillis(a.timestamp));
                workoutOptions = workoutOptionDocs.filter(d => typeof d.name === 'string' && !d.kind).map(d => ({ ...d, archived: !!d.archived }));
                workoutOptionsById = indexById(workoutOptions);
                workoutEntries = entryDocs;
                exercises = exerciseDocs.map(d => ({ ...d, archived: !!d.archived, order: d.order ?? 0 }));
                exercisesById = indexById(exercises);
                exerciseLogs = exerciseLogDocs;
                currentOptions = optionDocs.filter(d => typeof d.name === 'string' && !d.kind)
                    .map(d => ({ ...d, onPlan: d.onPlan !== false, meals: d.meals ?? [], archived: !!d.archived }));
                optionsById = indexById(currentOptions);
                currentEats = eatLogs;
                for (const [fn, arg] of [[renderCalendar, currentLogs], [updateMonthlySummary, currentLogs], [renderWeightChart, currentLogs], [renderWeeklySummary, undefined], [renderTodayTab, undefined], [renderPlanTab, undefined], [renderPlanWorkouts, undefined]]) {
                    try { arg !== undefined ? fn(arg) : fn(); } catch(e) { console.error(fn.name + ':', e); }
                }
                if (_activeModal && !_dayEditState && optionForm?.mode !== 'modal' && !optionForm?.date) {
                    const m = document.getElementById('dayModal');
                    if (m && !m.classList.contains('hidden')) {
                        try { window.showDayDetails(_activeModal.year, _activeModal.month, _activeModal.day); } catch(e) {}
                    }
                }

                const list = document.getElementById('historyList');
                const historyEntries = [
                    ...currentLogs,
                    ...eatLogs.map(l => ({ ...l, _isEat: true })),
                    ...entryDocs.map(e => ({ ...e, _isWorkout: true })),
                ].sort((a, b) => getMillis(b.timestamp) - getMillis(a.timestamp)).slice(0, 60);

                if (!historyEntries.length) {
                    list.innerHTML = '<li class="text-slate-400 italic">No history logged yet.</li>';
                    return;
                }
                list.innerHTML = historyEntries.map(log => {
                    const date = getLogDate(log.timestamp).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
                    let text;
                    if (log._isEat) {
                        const onPlan = optionsById.get(log.optionId)?.onPlan !== false;
                        text = `<span class="${onPlan ? 'text-emerald-600' : 'text-orange-500'} font-medium">${onPlan ? '✓' : '✗'} ${log.slot}:</span> ${escapeHtml(optionName(log.optionId))}`;
                    }
                    else if (log.type === 'diet')    text = `<span class="text-negative font-medium">Diet Break:</span> ${escapeHtml(log.description)}`;
                    else if (log.type === 'sleep')   text = `<span class="text-blue-500 font-medium">Sleep:</span> ${log.hours} hrs`;
                    else if (log.type === 'weight')  text = `<span class="text-purple-500 font-medium">Weight:</span> ${log.weight} lbs`;
                    else if (log._isWorkout) {
                        const lifts = exerciseLogDocs.filter(l => l.date === log.date).map(l => `${escapeHtml(exercisesById.get(l.exerciseId)?.name ?? 'Exercise')} ${exerciseText(exercisesById.get(l.exerciseId)?.kind, l)}`);
                        text = `<span class="text-primary font-medium">Workout:</span> ${workoutLabel(log)}${lifts.length ? ` <span class="text-slate-500">· ${lifts.join(', ')}</span>` : ''}`;
                    }
                    else return '';
                    return `<li class="p-3 bg-slate-50 rounded-lg border border-slate-100 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-1"><div class="flex-1 text-xs sm:text-sm">${text}</div><div class="text-[10px] text-slate-400 whitespace-nowrap">${date}</div></li>`;
                }).join('');
            };

            const uid = currentUser.uid;
            const q = col => query(collection(db, col), where('userId', '==', uid));
            const normDoc = (d, type) => normalizeLog({ id: d.id, ...d.data() }, type);
            // The Today and Plan tabs show "Loading…" until each of these has answered once.
            const pending = new Set(['meal_options', 'eat_logs', 'workout_options', 'workout_entries', 'exercises', 'exercise_logs']);
            const arrived = col => { if (pending.delete(col) && !pending.size) dataReady = true; };
            const migrationId = `${uid}_migration_v2`;
            const workoutMigrationId = `${uid}_workouts_migration_v1`;
            const burnUpgradeId      = `${uid}_workouts_migration_v2`;   // burn from exercises
            unsubscribers.push(onSnapshot(q('diet_breaks'),    s => { dietLogs         = s.docs.map(d => normDoc(d, 'diet')); refresh(); }));
            // The original app kept some diet breaks in workout_logs; only those are still read from it.
            unsubscribers.push(onSnapshot(q('workout_logs'),   s => { legacyDietLogs   = s.docs.filter(d => d.data().type === 'diet').map(d => normDoc(d, 'diet')); refresh(); }));
            unsubscribers.push(onSnapshot(q('sleep_logs'),     s => { sleepLogs        = s.docs.map(d => normDoc(d, 'sleep')); refresh(); }));
            unsubscribers.push(onSnapshot(q('weight_logs'),    s => { weightLogs       = s.docs.map(d => normDoc(d, 'weight')); refresh(); }));
            unsubscribers.push(onSnapshot(q('workout_entries'), s => { arrived('workout_entries'); entryDocs       = s.docs.map(d => normDoc(d)); refresh(); }));
            unsubscribers.push(onSnapshot(q('exercises'),       s => { arrived('exercises'); exerciseDocs    = s.docs.map(d => ({ id: d.id, ...d.data() })); exercisesLoaded = true; refresh(); upgradeBurnOnce(); }));
            unsubscribers.push(onSnapshot(q('exercise_logs'),   s => { arrived('exercise_logs'); exerciseLogDocs = s.docs.map(d => normDoc(d)); refresh(); }));
            unsubscribers.push(onSnapshot(q('workout_options'), s => {
                arrived('workout_options');
                workoutOptionDocs = s.docs.map(d => ({ id: d.id, ...d.data() }));
                workoutsConverted = workoutOptionDocs.some(d => d.id === workoutMigrationId);
                burnUpgraded      = workoutOptionDocs.some(d => d.id === burnUpgradeId);
                refresh();
                convertWorkoutsOnce();
                upgradeBurnOnce();
            }));
            unsubscribers.push(onSnapshot(q('eat_logs'),       s => { arrived('eat_logs'); eatLogs          = s.docs.map(d => normDoc(d)); refresh(); }));
            unsubscribers.push(onSnapshot(q('meal_options'),   s => {
                arrived('meal_options');
                optionDocs = s.docs.map(d => ({ id: d.id, ...d.data() }));
                converted  = optionDocs.some(d => d.id === migrationId);
                refresh();
                convertOnce();
            }));

            // One time only: copy meal_logs / snack_logs / extra_cal_logs into meal_options + eat_logs.
            // The old collections are left untouched as a backup and are not read again afterwards.
            let converting = false;
            async function convertOnce() {
                if (converting || converted !== false) return;
                converting = true;
                let total = 0;
                const ok = await dbOp(async () => {
                    const load = async col => (await getDocs(q(col))).docs.map(d => normDoc(d));
                    const [meals, snacks, extras] = await Promise.all([load('meal_logs'), load('snack_logs'), load('extra_cal_logs')]);
                    const { options, logs } = convertHistory({ uid, meals, snacks, extras, optionDocs });
                    const ops = [
                        ...options.map(o => {
                            const data = { name: o.name, cal: o.cal, protein: o.protein, fiber: o.fiber, onPlan: o.onPlan, meals: o.meals, archived: o.archived, userId: uid, timestamp: serverTimestamp() };
                            validateWrite('meal_options', data);
                            return b => b.set(doc(db, 'meal_options', o.id), data);
                        }),
                        ...logs.map(l => {
                            const data = { optionId: l.optionId, slot: l.slot, date: l.date, userId: uid, timestamp: l.timestamp ?? serverTimestamp() };
                            validateWrite('eat_logs', data);
                            return b => b.set(doc(db, 'eat_logs', l.id), data);
                        }),
                        // markers left by the previous version of options
                        ...optionDocs.filter(d => d.kind === 'hidden' || d.kind === 'meta').map(d => b => b.delete(doc(db, 'meal_options', d.id))),
                    ];
                    for (let i = 0; i < ops.length; i += 400) {
                        const batch = writeBatch(db);
                        ops.slice(i, i + 400).forEach(op => op(batch));
                        await batch.commit();
                    }
                    await setDoc(doc(db, 'meal_options', migrationId), { kind: 'migration', options: options.length, logs: logs.length, userId: uid, timestamp: serverTimestamp() });
                    total = logs.length;
                });
                if (ok && total) showToast(`Moved ${total} past entries to the new meal options`);
                if (!ok) converting = false;
            }

            // One time only: copy workout_checks / workouts / workout_logs into the workout collections.
            let convertingWorkouts = false;
            async function convertWorkoutsOnce() {
                if (convertingWorkouts || workoutsConverted !== false) return;
                convertingWorkouts = true;
                let total = 0;
                const ok = await dbOp(async () => {
                    const load = async col => (await getDocs(q(col))).docs.map(d => normDoc(d));
                    const [checks, oldWorkouts, oldLogs] = await Promise.all([load('workout_checks'), load('workouts'), load('workout_logs')]);
                    const r = convertWorkouts({ uid, checks, legacy: [...oldWorkouts, ...oldLogs] });
                    const put = (col, id, data) => { validateWrite(col, data); return b => b.set(doc(db, col, id), data); };
                    const stamp = { userId: uid, timestamp: serverTimestamp() };
                    const ops = [
                        ...r.workoutOptions.map(o => put('workout_options', o.id, { name: o.name, burn: o.burn, exerciseIds: o.exerciseIds, note: o.note, archived: o.archived, ...stamp })),
                        ...r.exercises.map(e => put('exercises', e.id, { name: e.name, kind: e.kind, intensity: e.intensity, order: e.order, start: e.start, note: e.note, archived: e.archived, ...stamp })),
                        ...r.entries.map(e => put('workout_entries', e.id, { optionId: e.optionId, date: e.date, userId: uid, timestamp: e.timestamp ?? serverTimestamp() })),
                        ...r.exerciseLogs.map(({ id, timestamp, ...l }) => put('exercise_logs', id, { ...l, userId: uid, timestamp: timestamp ?? serverTimestamp() })),
                    ];
                    for (let i = 0; i < ops.length; i += 400) {
                        const batch = writeBatch(db);
                        ops.slice(i, i + 400).forEach(op => op(batch));
                        await batch.commit();
                    }
                    await setDoc(doc(db, 'workout_options', workoutMigrationId), { kind: 'migration', entries: r.entries.length, exerciseLogs: r.exerciseLogs.length, userId: uid, timestamp: serverTimestamp() });
                    await setDoc(doc(db, 'workout_options', burnUpgradeId), { kind: 'migration', userId: uid, timestamp: serverTimestamp() });
                    total = r.entries.length;
                });
                if (ok && total) showToast(`Moved ${total} past workout days to the new format`);
                if (!ok) convertingWorkouts = false;
            }

            // One time only, for data converted before burn was calculated from exercises (adds Jog to Cardio, effort levels).
            let upgradingBurn = false;
            async function upgradeBurnOnce() {
                if (upgradingBurn || !exercisesLoaded || workoutsConverted !== true || burnUpgraded !== false) return;
                upgradingBurn = true;
                const ok = await dbOp(async () => {
                    const options = workoutOptionDocs.filter(d => typeof d.name === 'string' && !d.kind);
                    const { newExercises, exerciseUpdates, optionUpdates } = upgradeWorkouts({ uid, workoutOptions: options, exercises: exerciseDocs });
                    const batch = writeBatch(db);
                    for (const { id, ...e } of newExercises) { const data = { ...e, userId: uid, timestamp: serverTimestamp() }; validateWrite('exercises', data); batch.set(doc(db, 'exercises', id), data); }
                    for (const { id, ...u } of exerciseUpdates) batch.set(doc(db, 'exercises', id), u, { merge: true });
                    for (const { id, ...u } of optionUpdates) batch.set(doc(db, 'workout_options', id), u, { merge: true });
                    batch.set(doc(db, 'workout_options', burnUpgradeId), { kind: 'migration', userId: uid, timestamp: serverTimestamp() });
                    await batch.commit();
                });
                if (!ok) upgradingBurn = false;
            }
        }

        // ── Eating: each entry is just which option, which slot, and when ──
        window.logEat = async (slot, optionId, fallback, date) => {
            if (!currentUser) return;
            const o = optionsById.get(optionId) ?? fallback;
            if (!o) return;
            const data = { optionId, slot, date: date || todayStr(), userId: currentUser.uid, timestamp: serverTimestamp() };
            if (date) addFoodSlot = null;
            await dbOp(async () => {
                validateWrite('eat_logs', data);
                const ref = await addDoc(collection(db, 'eat_logs'), data);
                showToast(`${slot}: ${o.name}`, () => deleteDoc(ref));
            });
        };

        // ── Meal options ──
        async function saveOption(fields, editId) {
            if (!currentUser) return null;
            const clash = currentOptions.find(o => o.name.toLowerCase() === fields.name.toLowerCase() && o.id !== editId);
            if (clash) { showToast(`"${fields.name}" already exists${clash.archived ? ' (archived, restore it in the Plan tab)' : ''}`); return null; }
            let id = editId ?? optionDocId(currentUser.uid, fields.name);
            if (!editId && optionsById.has(id)) id += `-${Date.now().toString(36)}`;
            const data = { ...fields, archived: optionsById.get(editId)?.archived ?? false, userId: currentUser.uid, timestamp: serverTimestamp() };
            const ok = await dbOp(async () => {
                validateWrite('meal_options', data);
                await setDoc(doc(db, 'meal_options', id), data);
            });
            return ok ? { ...data, id } : null;
        }

        const rerenderForms = () => {
            renderTodayTab();
            renderPlanTab();
            if (_activeModal && !document.getElementById('dayModal').classList.contains('hidden')) showDayDetails(_activeModal.year, _activeModal.month, _activeModal.day);
        };
        window.openOptionForm      = (slot, onPlan = slot !== 'Extra', date) => { optionForm = { mode: 'log', slot, onPlan, date: date || undefined, meals: slot === 'Extra' ? ['Extra'] : [] }; rerenderForms(); };
        window.openPlanOptionForm  = editId => { optionForm = { mode: 'plan', editId }; rerenderForms(); };
        window.openModalOptionForm = editId => { optionForm = { mode: 'modal', editId }; rerenderForms(); };
        window.closeOptionForm     = () => { optionForm = null; rerenderForms(); };

        // While typing a name: earlier entries that match, tap one to log it again with the same macros.
        window.suggestOptions = text => {
            const el = document.getElementById('of_suggest');
            if (!el) return;
            const found = searchOptions(text, currentOptions, currentEats);
            el.innerHTML = found.length ? `<p class="text-[11px] text-slate-500">Had it before? Tap to log it again:</p>` + found.map(o => `
                <button onclick="logPrevious('${o.id}')" class="w-full flex items-center justify-between gap-2 px-2 py-1.5 bg-white border border-slate-200 rounded-lg text-left hover:border-emerald-300">
                    <span class="min-w-0">
                        <span class="block text-xs font-medium text-slate-700 truncate">${escapeHtml(o.name)}${o.onPlan ? '' : ' <span class="text-[10px] font-semibold text-orange-500">off plan</span>'}</span>
                        <span class="block text-[11px] text-slate-400">${macroText(macrosOf(o))}</span>
                    </span>
                    <span class="text-[10px] text-slate-400 shrink-0">${o.lastEaten ? `last ${shortDate(o.lastEaten)}` : 'not logged yet'}</span>
                </button>`).join('') : '';
        };
        window.logPrevious = async id => {
            const f = optionForm;
            if (!f || f.mode !== 'log') return;
            optionForm = null;
            await logEat(f.slot, id, null, f.date);
            rerenderForms();
        };

        window.submitOptionForm = async () => {
            const f = optionForm;
            if (!f) return;
            const val  = id => document.getElementById(id)?.value.trim() ?? '';
            const num  = id => { const v = parseFloat(val(id)); return isFinite(v) && v >= 0 ? v : null; };
            const name = val('of_name');
            const cal  = num('of_cal');
            if (!name) return showToast('Say what it is.');
            if (cal == null) return showToast('Enter the calories.');
            const fields = {
                name, cal, protein: num('of_protein') ?? 0, fiber: num('of_fiber') ?? 0,
                onPlan: !!document.getElementById('of_onplan')?.checked,
                meals: SLOT_NAMES.filter(m => document.getElementById(`of_meal_${m}`)?.checked),
            };
            // Logging something already saved under that name with the same numbers reuses it.
            const same = f.mode === 'log' && currentOptions.find(o => o.name.toLowerCase() === name.toLowerCase()
                && o.cal === fields.cal && o.protein === fields.protein && o.fiber === fields.fiber);
            // Logging a new version of something already saved (e.g. a bigger pizza) keeps both.
            if (!same && f.mode === 'log') fields.name = uniqueOptionName(name, fields.cal, currentOptions);
            const opt = same || await saveOption(fields, f.editId);
            if (!opt) return;
            optionForm = null;
            if (f.mode === 'log') await logEat(f.slot, opt.id, opt, f.date);
            else showToast(`${f.editId ? 'Updated' : 'Added'} ${name}`);
            rerenderForms();
        };

        window.setArchived = (id, archived) => currentUser && dbOp(() => setDoc(doc(db, 'meal_options', id), { archived }, { merge: true }));
        window.deleteOption = id => {
            const o = optionsById.get(id);
            if (!o || currentEats.some(l => l.optionId === id)) return showToast('It was logged before, so archive it instead.');
            if (!confirm(`Delete "${o.name}"?`)) return;
            return dbOp(() => deleteDoc(doc(db, 'meal_options', id)));
        };

        // ── Calendar ───────────────────────────────────────────────
        window.renderCalendar = (logs) => {
            const grid  = document.getElementById('calendarGrid');
            if (!grid) return;
            const now   = new Date();
            const year  = currentCalendarDate.getFullYear();
            const month = currentCalendarDate.getMonth();
            document.getElementById('calendarMonthLabel').innerText = new Intl.DateTimeFormat('en-US', { month: 'short', year: 'numeric' }).format(currentCalendarDate);

            const daysInMonth = new Date(year, month + 1, 0).getDate();
            const dietDates = new Set(logs.filter(l => l.type === 'diet').map(l => l.date));

            const cells = [];
            for (let i = 0; i < new Date(year, month, 1).getDay(); i++) cells.push('<div></div>');
            for (let i = 1; i <= daysInMonth; i++) {
                const dateStr  = dateKey(year, month, i);
                const d        = calcDayTotals(dateStr);
                const isToday  = i === now.getDate() && month === now.getMonth() && year === now.getFullYear();
                const isFuture = new Date(year, month, i) > now;

                let colorCls  = 'bg-slate-100 border-slate-200 text-slate-400';
                let scoreHtml = '';

                if (!isFuture && d.entries > 0) {
                    const net   = d.calsIn - getActualTDEE(dateStr);
                    const label = fmtNet(net);
                    if      (net <= -400) colorCls = 'bg-emerald-100 border-emerald-300 text-emerald-800';
                    else if (net <= -200) colorCls = 'bg-lime-100    border-lime-300    text-lime-800';
                    else if (net <=    0) colorCls = 'bg-amber-100   border-amber-300   text-amber-800';
                    else                  colorCls = 'bg-rose-100    border-rose-300    text-rose-800';
                    const indicator = d.proteinIn >= PROTEIN_TARGET
                        ? '<span class="absolute top-0.5 left-0.5 w-2 h-2 rounded-full bg-emerald-500"></span>'
                        : '<span class="absolute top-0.5 left-0.5 text-[8px] leading-none font-black text-rose-500">✗</span>';
                    scoreHtml = `${indicator}<span class="absolute bottom-0.5 left-1/2 -translate-x-1/2 text-[6px] leading-none font-bold opacity-70">${label}</span>`;
                }

                const ring     = isToday ? 'ring-2 ring-primary ring-offset-1' : '';
                const dietDot  = dietDates.has(dateStr) ? '<span class="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-negative"></span>' : '';
                const clickable = !isFuture ? `onclick="showDayDetails(${year},${month},${i})" style="cursor:pointer"` : '';
                cells.push(`<div ${clickable} class="relative flex items-center justify-center h-10 rounded-lg border ${colorCls} ${ring} text-sm font-medium">${i}${scoreHtml}${dietDot}</div>`);
            }
            grid.innerHTML = cells.join('');
        };

        // ── Save actions ───────────────────────────────────────────
        let isSavingSleep = false;
        window.saveSleepLog = async () => {
            const hours = parseFloat(document.getElementById('sleepInput').value);
            if (!isFinite(hours) || hours <= 0 || !currentUser || isSavingSleep) return showToast("Enter valid sleep hours.");
            isSavingSleep = true;
            try {
                const dateStr = todayStr();
                const docId = `${currentUser.uid}_${dateStr}_sleep`;
                const ref = doc(db, 'sleep_logs', docId);
                validateWrite('sleep_logs', { hours, date: dateStr, userId: currentUser.uid });
                await setDoc(ref, { hours, date: dateStr, userId: currentUser.uid, timestamp: serverTimestamp() });
                const sleepEl = document.getElementById('sleepInput');
                if (sleepEl) sleepEl.value = '';
                showToast("Sleep logged!", () => deleteDoc(ref));
            } catch(e) { showToast("DB Error: " + e.message); }
            finally { isSavingSleep = false; }
        };

        let isSavingWeight = false;
        window.saveWeightLog = async () => {
            const weight = parseFloat(document.getElementById('weightInput').value);
            if (!isFinite(weight) || weight <= 0 || !currentUser || isSavingWeight) return showToast("Enter valid weight.");
            isSavingWeight = true;
            try {
                const dateStr = todayStr();
                const docId = `${currentUser.uid}_${dateStr}_weight`;
                const ref = doc(db, 'weight_logs', docId);
                validateWrite('weight_logs', { weight, date: dateStr, userId: currentUser.uid });
                await setDoc(ref, { weight, date: dateStr, userId: currentUser.uid, timestamp: serverTimestamp() });
                document.getElementById('weightInput').value = '';
                showToast("Weight logged!", () => deleteDoc(ref));
            } catch(e) { showToast("DB Error: " + e.message); }
            finally { isSavingWeight = false; }
        };

        // ── Misc ───────────────────────────────────────────────────
        window.closeDayModal = () => { document.getElementById('dayModal').classList.add('hidden'); _activeModal = null; addFoodSlot = null; if (optionForm?.mode === 'modal' || optionForm?.date) optionForm = null; };

        let _dayEditState = null;
        let addFoodSlot = null;    // day details: which meal the "Add food" panel is adding to
        window.setAddFoodSlot = slot => { addFoodSlot = slot; if (_activeModal) showDayDetails(_activeModal.year, _activeModal.month, _activeModal.day); };
        let _activeModal  = null;
        window.editDayRow = (type, docId, year, month, day) => {
            if (type === 'sleep') {
                const sl = currentLogs.find(l => l.id === docId && l.type === 'sleep');
                _dayEditState = { type, docId, year, month, day, data: { hours: sl?.hours } };
            } else if (type === 'weight') {
                const wl = currentLogs.find(l => l.id === docId && l.type === 'weight');
                _dayEditState = { type, docId, year, month, day, data: { weight: wl?.weight } };
            }
            showDayDetails(year, month, day);
        };
        window.cancelDayEdit = (year, month, day) => { _dayEditState = null; showDayDetails(year, month, day); };
        window.saveDayEdit = async () => {
            if (!_dayEditState || !currentUser) return;
            const { type, docId, year, month, day } = _dayEditState;
            if (type === 'sleep') {
                const hours = parseFloat(document.getElementById('deHoursEdit')?.value);
                if (isFinite(hours) && hours > 0) await dbOp(() => setDoc(doc(db, 'sleep_logs', docId), { hours }, { merge: true }));
            } else if (type === 'weight') {
                const weight = parseFloat(document.getElementById('deWeightEdit')?.value);
                if (isFinite(weight) && weight > 0) await dbOp(() => setDoc(doc(db, 'weight_logs', docId), { weight }, { merge: true }));
            }
            _dayEditState = null;
            showDayDetails(year, month, day);
        };

        window.showDayDetails = (year, month, day) => {
            _activeModal = {year, month, day};
            const dateStr = dateKey(year, month, day);
            document.getElementById('dayModalTitle').textContent =
                new Date(year, month, day).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric' });

            const burn = burnOf(dateStr);
            const tdee = burn.tdee;
            const dayWeight = weightOn(dateStr, weightLogs());
            const rows = [];
            const inDay = log => log.date === dateStr;

            const addRow = (label, value, success, editFn, editLabel = 'Edit') => {
                const bg   = success === true  ? 'bg-emerald-50 border-emerald-100' :
                             success === false ? 'bg-orange-50 border-orange-100'  : 'bg-slate-50 border-slate-100';
                const icon = success === true  ? '<span class="text-emerald-500 font-bold">✓</span>' :
                             success === false ? '<span class="text-orange-500 font-bold">✗</span>' : '<span class="text-slate-400">—</span>';
                const editBtn = editFn ? `<button onclick="${editFn}" class="text-[11px] text-slate-400 hover:text-indigo-600 shrink-0 px-1 ml-1 transition-colors">${editLabel}</button>` : '';
                rows.push(`<div class="flex items-center gap-3 p-3 ${bg} rounded-xl border">
                    ${icon}
                    <p class="flex-1 text-sm font-medium text-slate-700">${label}</p>
                    <p class="text-xs font-medium text-slate-500">${value}</p>
                    ${editBtn}
                </div>`);
            };

            // Sleep
            const sleepLog = currentLogs.find(l => l.type === 'sleep' && inDay(l));
            if (sleepLog) addRow('Sleep', `${sleepLog.hours} hrs${sleepLog.hours >= 7 ? '' : ' ⚠ under 7h'}`, sleepLog.hours >= 7, `editDayRow('sleep','${sleepLog.id}',${year},${month},${day})`);

            // Weight
            const weightLog = currentLogs.find(l => l.type === 'weight' && inDay(l));
            if (weightLog) addRow('Weight', `${weightLog.weight} lbs`, true, `editDayRow('weight','${weightLog.id}',${year},${month},${day})`);

            // Food: one row per eat log, in the order eaten
            const eats = currentEats.filter(inDay).sort((a, b) => SLOT_NAMES.indexOf(a.slot) - SLOT_NAMES.indexOf(b.slot) || getMillis(a.timestamp) - getMillis(b.timestamp));
            let snackNo = 0;
            for (const l of eats) {
                const o = optionsById.get(l.optionId);
                const label = l.slot === 'Snack' ? `Snack ${++snackNo}` : l.slot;
                const onPlan = o?.onPlan !== false;
                rows.push(`<div class="flex items-center gap-3 p-3 ${onPlan ? 'bg-emerald-50 border-emerald-100' : 'bg-orange-50 border-orange-100'} rounded-xl border">
                    <span class="${onPlan ? 'text-emerald-500' : 'text-orange-500'} font-bold">${onPlan ? '✓' : '✗'}</span>
                    <div class="flex-1 min-w-0">
                        <p class="text-sm font-medium text-slate-700">${label} <span class="font-normal text-slate-500">· ${escapeHtml(optionName(l.optionId))}</span></p>
                        <p class="text-[11px] text-slate-400">${macroText(macrosOf(o))}</p>
                    </div>
                    ${o ? `<button onclick="openModalOptionForm('${o.id}')" class="text-[11px] text-slate-400 hover:text-indigo-600 shrink-0">Edit</button>` : ''}
                    <button onclick="undoLog('eat_logs','${l.id}')" class="text-[11px] text-slate-400 hover:text-rose-500 shrink-0">Remove</button>
                </div>`);
            }

            // Add food to this day: pick the meal, then an option (or search / enter a new one).
            if (!(optionForm?.date === dateStr)) {
                const chip = s => `<button onclick="setAddFoodSlot('${s}')" class="px-2.5 py-1 rounded-full border text-xs font-semibold ${addFoodSlot === s ? 'bg-emerald-500 border-emerald-500 text-white' : 'border-slate-200 text-slate-500 hover:border-emerald-300'}">${s === 'Extra' ? 'Something else' : s}</button>`;
                rows.push(addFoodSlot
                    ? `<div class="p-3 bg-white border border-slate-200 rounded-xl space-y-2">
                        <div class="flex items-center justify-between"><p class="text-sm font-semibold text-slate-800">Add food</p><button onclick="setAddFoodSlot(null)" class="text-xs text-slate-400 hover:text-slate-600">Cancel</button></div>
                        <div class="flex flex-wrap gap-1.5">${SLOT_NAMES.map(chip).join('')}</div>
                        <div class="flex flex-wrap gap-2">${optionButtons(addFoodSlot, dateStr)}</div>
                    </div>`
                    : `<button onclick="setAddFoodSlot('${MEAL_SLOTS.find(s => !eats.some(l => l.slot === s)) ?? 'Snack'}')" class="w-full py-2 border-2 border-dashed border-slate-200 rounded-xl text-xs font-semibold text-slate-500 hover:text-emerald-600 hover:border-emerald-300">+ Add food</button>`);
            }

            // Workout
            const wLog = findWorkout(dateStr);
            if (wLog) {
                addRow('Workout', workoutLabel(wLog), true, `undoWorkout('${dateStr}')`, 'Change');
                exerciseLogs.filter(l => l.date === dateStr)
                    .sort((a, b) => (exercisesById.get(a.exerciseId)?.order ?? 99) - (exercisesById.get(b.exerciseId)?.order ?? 99))
                    .forEach(l => {
                        const ex = exercisesById.get(l.exerciseId);
                        addRow(escapeHtml(ex?.name ?? 'Exercise'), `${exerciseText(ex?.kind, l)} · ~${exerciseBurn(ex, l, dayWeight)} cal`, true);
                    });
            } else {
                const btns = workoutOptions.filter(o => !o.archived).map(o =>
                    `<button onclick="saveWorkoutForDate('${o.id}',${year},${month},${day})" class="flex-1 py-1.5 rounded-lg border-2 border-slate-200 text-xs font-semibold text-slate-500 hover:border-emerald-300 hover:text-emerald-600 transition-colors">${escapeHtml(o.name)}</button>`).join('');
                rows.push(`<div class="p-3 bg-slate-50 border border-slate-100 rounded-xl">
                    <p class="text-sm font-semibold text-slate-800 mb-2">Workout</p>
                    <div class="flex gap-2">${btns}</div>
                </div>`);
            }

            // ── Calorie + protein summary ──
            const { calsIn, proteinIn, fiberIn } = calcDayTotals(dateStr);

            if (calsIn > 0 || proteinIn > 0) {
                const goalBlock = (label, value, target) => {
                    const met = value >= target;
                    return `<div>
                            <div class="flex justify-between items-baseline mb-1">
                                <span class="text-xs font-bold text-slate-500 uppercase tracking-wide">${label}</span>
                                <span class="text-xs font-bold ${met ? 'text-emerald-600' : 'text-amber-500'}">${met ? 'Goal met!' : `${target - value}g to go`}</span>
                            </div>
                            <div class="flex justify-between text-xs text-slate-500 mb-1.5">
                                <span>Consumed <span class="font-semibold text-slate-700">${value}g</span></span>
                                <span>Target <span class="font-semibold text-slate-700">${target}g</span></span>
                            </div>
                            <div class="w-full bg-slate-200 rounded-full h-2">
                                <div class="${met ? 'bg-emerald-400' : 'bg-amber-400'} h-2 rounded-full transition-all" style="width:${Math.min(100, Math.round(value / target * 100))}%"></div>
                            </div>
                        </div>`;
                };
                let calBlock = '';
                if (calsIn > 0) {
                    const net      = calsIn - tdee;
                    const netLabel = fmtNet(net);
                    const netColor = net <= 0 ? 'text-emerald-600' : 'text-rose-500';
                    const barPct   = Math.min(100, Math.round(calsIn / tdee * 100));
                    const barColor = net <= 0 ? 'bg-emerald-400' : 'bg-rose-400';
                    calBlock = `
                        <div class="mb-3">
                            <div class="flex justify-between items-baseline mb-1">
                                <span class="text-xs font-bold text-slate-500 uppercase tracking-wide">Calories</span>
                                <span class="text-xs font-bold ${netColor}">${netLabel} cal (${net <= 0 ? 'deficit' : 'surplus'})</span>
                            </div>
                            <div class="flex justify-between text-xs text-slate-500 mb-1.5">
                                <span>Consumed <span class="font-semibold text-slate-700">${calsIn}</span></span>
                                <span>Burned <span class="font-semibold text-slate-700">${tdee}</span> <span class="text-[10px] text-slate-400">(${burn.base} resting${burn.exercise ? ` + ${burn.exercise} ${burn.estimated ? 'typical workout' : 'exercise'}` : ''})</span></span>
                            </div>
                            <div class="w-full bg-slate-200 rounded-full h-2">
                                <div class="${barColor} h-2 rounded-full transition-all" style="width:${barPct}%"></div>
                            </div>
                        </div>`;
                }
                rows.unshift(`
                    <div class="p-3 bg-slate-50 rounded-xl border border-slate-200 mb-1">
                        ${calBlock}
                        <div class="space-y-3">
                            ${goalBlock('Protein', proteinIn, PROTEIN_TARGET)}
                            ${goalBlock('Fiber', fiberIn, FIBER_TARGET)}
                        </div>
                    </div>`);
            }

            if (rows.length === 0) rows.push('<p class="text-sm text-slate-400 italic text-center py-4">Nothing recorded for this day.</p>');
            let editFormHtml = '';
            if (_dayEditState && _dayEditState.year === year && _dayEditState.month === month && _dayEditState.day === day) {
                const { type, data } = _dayEditState;
                if (type === 'sleep') {
                    editFormHtml = `<div class="p-3 bg-blue-50 border border-blue-200 rounded-xl mb-2 space-y-2">
                        <p class="text-xs font-bold text-blue-700 uppercase tracking-wide">Edit Sleep</p>
                        <div class="flex gap-2"><label class="text-xs text-slate-500 w-20 shrink-0 self-center">Hours</label><input id="deHoursEdit" type="number" value="${data.hours ?? ''}" min="0" max="24" step="0.1" class="flex-1 p-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-blue-300"></div>
                        <div class="flex gap-2 pt-1"><button onclick="saveDayEdit()" class="flex-1 py-1.5 bg-blue-500 hover:bg-blue-600 text-white text-xs font-semibold rounded-lg">Save</button><button onclick="cancelDayEdit(${year},${month},${day})" class="flex-1 py-1.5 border border-slate-200 text-slate-500 text-xs rounded-lg hover:bg-slate-100">Cancel</button></div>
                    </div>`;
                } else if (type === 'weight') {
                    editFormHtml = `<div class="p-3 bg-purple-50 border border-purple-200 rounded-xl mb-2 space-y-2">
                        <p class="text-xs font-bold text-purple-700 uppercase tracking-wide">Edit Weight</p>
                        <div class="flex gap-2"><label class="text-xs text-slate-500 w-20 shrink-0 self-center">lbs</label><input id="deWeightEdit" type="number" value="${data.weight ?? ''}" min="0" step="0.1" class="flex-1 p-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-purple-300"></div>
                        <div class="flex gap-2 pt-1"><button onclick="saveDayEdit()" class="flex-1 py-1.5 bg-purple-500 hover:bg-purple-600 text-white text-xs font-semibold rounded-lg">Save</button><button onclick="cancelDayEdit(${year},${month},${day})" class="flex-1 py-1.5 border border-slate-200 text-slate-500 text-xs rounded-lg hover:bg-slate-100">Cancel</button></div>
                    </div>`;
                }
            }
            if (optionForm?.mode === 'modal' || optionForm?.date === dateStr) editFormHtml = `<div class="mb-2">${optionFormHtml()}</div>`;
            document.getElementById('dayModalBody').innerHTML = editFormHtml + rows.join('');
            document.getElementById('dayModal').classList.remove('hidden');
        };

        window.changeMonth  = (d) => { currentCalendarDate = new Date(currentCalendarDate.getFullYear(), currentCalendarDate.getMonth() + d, 1); renderCalendar(currentLogs); updateMonthlySummary(currentLogs); };
        window.resetCalendar = () => { currentCalendarDate = new Date(); renderCalendar(currentLogs); updateMonthlySummary(currentLogs); };
        let _toastTimer = null;
        window.showToast = (m, undoFn) => {
            const t = document.getElementById('toast');
            if (_toastTimer) clearTimeout(_toastTimer);
            if (undoFn) {
                t.innerHTML = `${m} <button onclick="window._pendingUndo&&window._pendingUndo()" class="ml-3 underline font-bold text-white/90 hover:text-white">Undo</button>`;
                window._pendingUndo = () => { undoFn(); t.classList.add('hidden'); window._pendingUndo = null; };
            } else {
                t.textContent = m;
                window._pendingUndo = null;
            }
            t.classList.remove('hidden');
            _toastTimer = setTimeout(() => { t.classList.add('hidden'); window._pendingUndo = null; }, undoFn ? 5000 : 3000);
        };
        // Render UI immediately so the app shows even before Firebase auth responds
        initUI();

        function updateOnlineStatus() {
            document.getElementById('offline-banner')?.classList.toggle('hidden', navigator.onLine);
        }
        window.addEventListener('online',  updateOnlineStatus);
        window.addEventListener('offline', updateOnlineStatus);
        updateOnlineStatus();

        const OWNER_ID = 'aldo_awt_owner';
        onAuthStateChanged(auth, u => {
            if (u) { currentUser = { ...u, uid: OWNER_ID }; setupRealtimeLogs(); }
        });
        signInAnonymously(auth);
    