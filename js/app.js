        import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
        import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
        import { getFirestore, collection, addDoc, doc, setDoc, onSnapshot, serverTimestamp, query, where, deleteDoc } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";
        import {
            PROTEIN_TARGET, FIBER_TARGET, MEALS, DRINK, planFor, LUNCH_PROTEINS, DRINK_OPTIONS, WORKOUTS,
            dateKey, ymd, todayStr, parseDateKey, getLogDate, getMillis, normalizeLog,
            drinkChoice, mealMacros, snackMacros, calcDayTotals as calcTotals, tdeeFor, fmtNet, average, validateWrite,
            OPTION_MEALS, MEAL_NOTES, BUILTIN_OPTIONS, optionMacros, optionsFor, optionDocId, slugify, planRange, optionsFromHistory,
        } from './logic.js';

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

        /**
         * @typedef {{ id: string, meal: string, date: string, followed: boolean, cal: number, protein: number, notes: string, userId: string, choice?: string }} MealLog
         * @typedef {{ id: string, hours: number, date: string, userId: string, type: 'sleep' }} SleepLog
         * @typedef {{ id: string, weight: number, date: string, userId: string, type: 'weight' }} WeightLog
         * @typedef {{ id: string, slot: number, food: string, cal: number, date: string, userId: string, type: 'snack' }} SnackLog
         */

        const LIFT_PLAN = [
            { id: 'squats',        name: 'Squats',        sets: 3, reps: 12, weight: 50,   wUnit: 'lb'  },
            { id: 'pushups',       name: 'Pushups',        sets: 3, reps: 10 },
            { id: 'planks',        name: 'Planks',         sets: 3, dur: 1,  dUnit: 'min'  },
            { id: 'dumbbellRow',   name: 'Dumbbell Row',   sets: 3, reps: 12 },
            { id: 'overheadPress', name: 'Overhead Press', sets: 3, reps: 12 },
            { id: 'walk',          name: 'Walk',           dist: 2, dUnit: 'mi' },
        ];

        let liftFormOpen   = false;
        let liftFormValues = {};

        let currentCalendarDate = new Date();
        let currentLogs = [];
        let currentMealLogs = [];
        let currentSnackLogs = [];
        let currentExtraCals = [];
        let offPlanPendingMeal = null;
        let currentOptions = [];          // custom meal/snack options from Firestore
        let hiddenOptions  = new Set();   // ids of built-in options the user hid
        let optionForm     = null;        // { meal, slot?, mode: 'log' | 'plan', editId? } — at most one open
        const openPlanSections = new Set();
        const dbOp = async (fn) => { try { await fn(); return true; } catch(e) { showToast('DB Error: ' + e.message); return false; } };
        const findWorkout   = dateStr => currentLogs.find(l => l.type === 'workout_session' && l.date === dateStr);
        const getActualTDEE = dateStr => tdeeFor(findWorkout(dateStr));
        const calcDayTotals = dateStr => calcTotals(dateStr, currentMealLogs, currentSnackLogs, currentExtraCals);
        const progressBar = (value, max, colorClass) =>
            `<div class="w-full bg-slate-100 rounded-full h-2"><div class="${colorClass} h-2 rounded-full transition-all" style="width:${Math.min(100, Math.round(value / max * 100))}%"></div></div>`;

        const escapeHtml = (str) => {
            const div = document.createElement('div');
            div.textContent = str ?? '';
            return div.innerHTML;
        };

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
        const drinkLabel = ml => {
            const d = DRINK_OPTIONS[drinkChoice(ml)] ?? DRINK_OPTIONS.skip;
            return d.cal > 0 ? `${d.label} · ${d.cal} cal` : d.label;
        };
        const optionSuffix = ml => {
            const name = ml.optionName ?? LUNCH_PROTEINS[ml.variant];
            return name ? ` · ${escapeHtml(name)}` : '';
        };
        const workoutLabel = w => WORKOUTS[w.workoutType]?.label ?? escapeHtml(w.workoutType);
        const macroText = m => [`${m.cal} cal`, m.protein ? `${m.protein}g protein` : '', m.fiber ? `${m.fiber}g fiber` : ''].filter(Boolean).join(' · ');
        const findOption = id => BUILTIN_OPTIONS.find(o => o.id === id) ?? currentOptions.find(o => o.id === id);
        const btnBase = 'px-2.5 py-1.5 rounded-lg border-2 text-xs font-semibold transition-colors whitespace-nowrap';

        // Buttons for every option of a meal; `action(o)` returns the onclick JS for that option.
        function optionButtons(meal, action, newAction) {
            const btns = optionsFor(meal, currentOptions, hiddenOptions).map(o => o.onPlan
                ? `<button onclick="${action(o)}" class="${btnBase} border-slate-200 text-slate-500 hover:border-emerald-300 hover:text-emerald-600">✓ ${escapeHtml(o.name)}</button>`
                : `<button onclick="${action(o)}" class="${btnBase} border-orange-200 text-orange-500 hover:border-orange-300" title="Off plan">${escapeHtml(o.name)}</button>`);
            btns.push(`<button onclick="${newAction}" class="${btnBase} border-dashed border-slate-300 text-slate-400 hover:text-slate-600">+ New</button>`);
            return btns.join('');
        }

        function optionFormHtml() {
            const f = optionForm;
            const o = f.editId ? currentOptions.find(x => x.id === f.editId) : null;
            const field = (id, label, type, value, attrs = '') =>
                `<label class="block"><span class="text-[11px] text-slate-500">${label}</span>
                    <input id="${id}" type="${type}" value="${value ?? ''}" ${attrs} class="w-full p-1.5 border border-slate-300 rounded-lg bg-white text-sm focus:outline-none focus:ring-2 focus:ring-emerald-300"></label>`;
            const what = f.meal === 'Snack' ? 'snack' : f.meal.toLowerCase();
            return `<div class="p-3 bg-emerald-50 border border-emerald-200 rounded-xl space-y-2">
                <p class="text-xs font-bold text-emerald-700 uppercase tracking-wide">${o ? 'Edit' : 'New'} ${what} option</p>
                ${field('of_name', 'Name', 'text', escapeHtml(o?.name ?? ''), 'placeholder="e.g. Veggie sandwich"')}
                <div class="grid grid-cols-3 gap-2">
                    ${field('of_cal', 'Calories', 'number', o?.cal, 'min="0"')}
                    ${field('of_protein', 'Protein (g)', 'number', o?.protein, 'min="0"')}
                    ${field('of_fiber', 'Fiber (g)', 'number', o?.fiber, 'min="0" step="0.5"')}
                </div>
                <label class="flex items-center gap-2 text-xs text-slate-600"><input id="of_onplan" type="checkbox" ${o?.onPlan === false ? '' : 'checked'}> Counts as on plan</label>
                <div class="flex gap-2 pt-1">
                    <button onclick="submitOptionForm()" class="flex-1 py-1.5 bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold rounded-lg">${f.mode === 'log' ? 'Save & log' : 'Save'}</button>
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
            currentMealLogs.filter(ml => weekDates.has(ml.date) && ml.meal !== DRINK).forEach(ml => { mealsLogged++; if (ml.followed) mealsOnPlan++; });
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
            const wLogs = currentLogs.filter(l => l.type === 'workout_session' && weekDates.has(l.date));
            const liftDays = wLogs.filter(w => w.workoutType === 'lift_walk').length;
            const walkDays = wLogs.filter(w => w.workoutType === 'walk').length;
            const restDays = wLogs.filter(w => w.workoutType === 'rest').length;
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
                        ${tile('Workouts', wLogs.length ? `${liftDays}L · ${walkDays}W · ${restDays}R` : '—', wLogs.length ? 'lift · walk · rest' : 'nothing logged')}
                        ${tile('Avg sleep', avgSleep ? `${avgSleep} hrs` : '—', avgSleep ? `${sleepLogs.length} nights` : 'nothing logged')}
                    </div>
                </section>`;
        }

        function renderLiftForm() {
            const inp = (id, field, val, step) =>
                `<input type="number" id="lf_${id}_${field}" value="${liftFormValues[`${id}_${field}`] ?? val}" min="0" step="${step ?? 1}" oninput="liftFormValues['${id}_${field}']=this.value" class="w-11 text-xs text-center border border-slate-200 rounded-md px-1 py-1 focus:outline-none focus:ring-1 focus:ring-emerald-400">`;
            const rows = LIFT_PLAN.map(ex => {
                let detail;
                if ('dist' in ex)
                    detail = `${inp(ex.id,'dist',ex.dist,'0.5')} <span class="text-xs text-slate-400">${ex.dUnit}</span>`;
                else if ('dur' in ex)
                    detail = `${inp(ex.id,'sets',ex.sets)} <span class="text-xs text-slate-400">sets ×</span> ${inp(ex.id,'dur',ex.dur,'0.5')} <span class="text-xs text-slate-400">${ex.dUnit}</span>`;
                else if ('weight' in ex)
                    detail = `${inp(ex.id,'sets',ex.sets)} <span class="text-xs text-slate-400">×</span> ${inp(ex.id,'reps',ex.reps)} <span class="text-xs text-slate-400">@ </span>${inp(ex.id,'weight',ex.weight)} <span class="text-xs text-slate-400">${ex.wUnit}</span>`;
                else
                    detail = `${inp(ex.id,'sets',ex.sets)} <span class="text-xs text-slate-400">sets ×</span> ${inp(ex.id,'reps',ex.reps)} <span class="text-xs text-slate-400">reps</span>`;
                return `<div class="flex items-center gap-1.5">
                    <span class="text-xs font-medium text-slate-700 w-28 shrink-0">${ex.name}</span>
                    ${detail}
                </div>`;
            }).join('');
            return `<div class="p-3 bg-white border border-slate-200 shadow-sm rounded-xl">
                <div class="flex items-center justify-between mb-3">
                    <p class="text-sm font-semibold text-slate-800">Today's Lift</p>
                    <button onclick="closeLiftForm()" class="text-xs text-slate-400 hover:text-slate-600 transition-colors">Cancel</button>
                </div>
                <div class="space-y-2.5 mb-3">${rows}</div>
                <button onclick="saveLiftWorkout()" class="w-full py-2 bg-emerald-500 hover:bg-emerald-600 text-white text-xs font-semibold rounded-lg transition-colors">Log Workout</button>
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

            // ── Snacks — 2 per day, any time, pick from saved options ──
            [1, 2].forEach(slot => {
                const snackLog = currentSnackLogs.find(l => l.date === dateStr && l.slot === slot);
                if (snackLog) {
                    done.push(completedItem(`Snack ${slot}`, `${escapeHtml(snackLog.food)} · ${snackMacros(snackLog).cal} cal`, true, `undoLog('snack_logs','${snackLog.id}')`, 'Undo'));
                } else if (optionForm?.mode === 'log' && optionForm.meal === 'Snack' && optionForm.slot === slot) {
                    active.push(optionFormHtml());
                } else {
                    const btns = optionButtons('Snack', o => `saveSnackLog(${slot},'${o.id}')`, `openOptionForm('Snack',${slot})`);
                    active.push(`
                        <div class="p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
                            <p class="text-sm font-semibold text-slate-800 mb-2">Snack ${slot}</p>
                            <div class="flex flex-wrap gap-2">${btns}</div>
                        </div>`);
                }
            });

            // ── Meals — always interactive; lighter styling before window opens ──
            MEALS.forEach(m => {
                if (m.name === DRINK) return; // handled separately below
                const mealLog = currentMealLogs.find(l => l.date === dateStr && l.meal === m.name);
                if (mealLog) {
                    const mCal = mealMacros(mealLog).cal;
                    const val = mealLog.followed ? `On plan${optionSuffix(mealLog)} · ${mCal} cal` : `Off plan${mealLog.notes ? ' · ' + escapeHtml(mealLog.notes) : ''} · ${mCal} cal`;
                    done.push(completedItem(m.name, val, mealLog.followed, `undoLog('meal_logs','${mealLog.id}')`, 'Undo'));
                } else if (offPlanPendingMeal === m.name) {
                    active.push(`
                        <div class="p-3 bg-orange-50 border border-orange-200 rounded-xl">
                            <p class="text-sm font-semibold text-slate-800 mb-0.5">${m.name} — Off plan</p>
                            <p class="text-xs text-slate-500 mb-2">What did you have instead? <span class="text-slate-400">(optional)</span></p>
                            <input type="text" id="offPlanInput" placeholder="e.g. Pizza, burger…"
                                class="w-full p-2 border border-slate-300 rounded-lg bg-white text-sm mb-2 focus:outline-none focus:ring-2 focus:ring-orange-300">
                            <div class="flex items-center gap-2 mb-2">
                                <label class="text-xs text-slate-500 shrink-0">Est. calories</label>
                                <input type="number" id="offPlanCal" value="1500" min="0"
                                    class="flex-1 p-2 border border-slate-300 rounded-lg bg-white text-sm text-center focus:outline-none focus:ring-2 focus:ring-orange-300">
                            </div>
                            <div class="flex items-center gap-2 mb-2">
                                <label class="text-xs text-slate-500 shrink-0">Est. protein (g)</label>
                                <input type="number" id="offPlanProtein" value="${planFor(m.name, dateStr).protein}" min="0"
                                    class="flex-1 p-2 border border-slate-300 rounded-lg bg-white text-sm text-center focus:outline-none focus:ring-2 focus:ring-orange-300">
                            </div>
                            <div class="flex items-center gap-2 mb-2">
                                <label class="text-xs text-slate-500 shrink-0">Est. fiber (g)</label>
                                <input type="number" id="offPlanFiber" value="0" min="0"
                                    class="flex-1 p-2 border border-slate-300 rounded-lg bg-white text-sm text-center focus:outline-none focus:ring-2 focus:ring-orange-300">
                            </div>
                            <label class="flex items-center gap-2 text-xs text-slate-600 mb-2"><input id="offPlanSave" type="checkbox"> Save as an option for next time (needs a name above)</label>
                            <div class="flex gap-2">
                                <button onclick="saveOffPlanMeal('${m.name}')" class="flex-1 py-1.5 bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold rounded-lg transition-colors">Save</button>
                                <button onclick="skipOffPlanNote('${m.name}')" class="flex-1 py-1.5 border border-slate-200 text-slate-500 text-xs font-semibold rounded-lg hover:bg-slate-100 transition-colors">Skip note</button>
                            </div>
                        </div>`);
                } else if (optionForm?.mode === 'log' && optionForm.meal === m.name) {
                    active.push(optionFormHtml());
                } else {
                    const off = `<button onclick="startOffPlanEntry('${m.name}')" class="${btnBase} border-slate-200 text-slate-500 hover:border-red-300 hover:text-red-500">✗ Off plan</button>`;
                    const btns = optionButtons(m.name, o => `logOption('${o.id}')`, `openOptionForm('${m.name}')`) + off;
                    const isActive = hour >= m.start;
                    const cardCls  = isActive ? 'bg-white border-slate-200 shadow-sm' : 'bg-slate-50 border-slate-200';
                    (isActive ? active : future).push(`
                        <div class="p-3 border rounded-xl ${cardCls}">
                            <div class="mb-2">
                                <p class="text-sm font-semibold ${isActive ? 'text-slate-800' : 'text-slate-600'}">${m.name}</p>
                                <p class="text-xs text-slate-400">${fmt(m.start)}–${fmt(m.end)}</p>
                            </div>
                            <div class="flex flex-wrap gap-2">${btns}</div>
                        </div>`);
                }
            });

            // ── Daily Drink — no longer in the plan; only shown if one was already logged today ──
            const eveningDrinkLog = currentMealLogs.find(l => l.date === dateStr && l.meal === DRINK);
            if (eveningDrinkLog) {
                done.push(completedItem('Daily Drink', drinkLabel(eveningDrinkLog), true, `undoLog('meal_logs','${eveningDrinkLog.id}')`, 'Undo'));
            }

            // ── Extra calories ──
            const todayExtras = currentExtraCals.filter(e => e.date === dateStr);
            const extraTotal  = todayExtras.reduce((s, e) => s + (e.calories || 0), 0);
            if (todayExtras.length) {
                done.push(`<div class="p-3 bg-orange-50 rounded-xl border border-orange-200">
                    <p class="text-sm font-semibold text-orange-700 mb-1">Unplanned · +${extraTotal} cal</p>
                    <div class="flex flex-wrap gap-1.5">
                        ${todayExtras.map(e => `<span class="inline-flex items-center gap-1 text-xs bg-orange-100 text-orange-700 px-2 py-0.5 rounded-full">${e.note ? escapeHtml(e.note) + ' · ' : ''}${e.calories} cal<button onclick="undoLog('extra_cal_logs','${e.id}')" class="ml-0.5 text-orange-400 hover:text-orange-700 leading-none transition-colors">×</button></span>`).join('')}
                    </div>
                </div>`);
            }
            active.push(`
                <div class="p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
                    <p class="text-sm font-semibold text-slate-800 mb-2">Log unplanned calories</p>
                    <div class="flex gap-2 items-center">
                        <input type="text" id="extraCalNote" placeholder="What was it?" class="flex-1 min-w-0 p-2 border border-slate-300 rounded-lg bg-slate-50 text-sm focus:outline-none focus:ring-2 focus:ring-orange-300">
                        <input type="number" id="extraCalAmount" placeholder="cal" min="1" class="w-16 p-2 border border-slate-300 rounded-lg bg-slate-50 text-center text-sm focus:outline-none focus:ring-2 focus:ring-orange-300">
                        <button onclick="saveExtraCals()" class="px-3 py-2 bg-orange-500 hover:bg-orange-600 text-white text-sm font-medium rounded-lg transition-colors">Add</button>
                    </div>
                </div>`);

            // ── Workout — 3-option daily picker ──
            const workoutLog = findWorkout(dateStr);
            if (workoutLog && !liftFormOpen) {
                const isLift = workoutLog.workoutType === 'lift_walk';
                const action = isLift ? `editLiftLog('${workoutLog.id}')` : `undoLog('workout_checks','${workoutLog.id}')`;
                done.push(completedItem('Workout', workoutLabel(workoutLog), true, action, isLift ? 'Edit' : 'Undo'));
            } else if (liftFormOpen) {
                const card = renderLiftForm();
                if (hour >= 17) active.push(card);
                else future.push(card);
            } else {
                const btn = (onclick, label) => `<button onclick="${onclick}" class="flex-1 py-1.5 rounded-lg border-2 border-slate-200 text-xs font-semibold text-slate-500 hover:border-emerald-300 hover:text-emerald-600 transition-colors">${label}</button>`;
                const btns = [btn("openLiftForm()",'Lift + Walk'), btn("saveWorkoutType('walk')",'Walk'), btn("saveWorkoutType('rest')",'Rest')].join('');
                const card = `<div class="p-3 bg-white border border-slate-200 shadow-sm rounded-xl">
                    <p class="text-sm font-semibold text-slate-800 mb-2">Workout</p>
                    <div class="flex gap-2">${btns}</div>
                </div>`;
                if (hour >= 17) active.push(card);
                else future.push(card);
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
        function renderPlanTab() {
            const el = document.getElementById('plan-meals');
            if (!el) return;
            const date = todayStr();
            const fmtRange = ([a, b], unit) => a === b ? `${a.toLocaleString('en-US')}${unit}` : `${a.toLocaleString('en-US')}–${b.toLocaleString('en-US')}${unit}`;
            const action = (onclick, label, hover) => `<button onclick="${onclick}" class="text-[11px] text-slate-400 ${hover} transition-colors">${label}</button>`;

            const sections = OPTION_MEALS.map(meal => {
                const id    = meal.toLowerCase();
                const opts  = optionsFor(meal, currentOptions, hiddenOptions);
                const onPlanMacros = opts.filter(o => o.onPlan).map(o => optionMacros(o, date));
                let summary;
                if (meal === 'Snack') summary = '×2 per day · 1 protein + 1 fiber';
                else if (onPlanMacros.length === 1) summary = `~${macroText(onPlanMacros[0])}`;
                else if (onPlanMacros.length) {
                    const cals = onPlanMacros.map(m => m.cal);
                    summary = `${onPlanMacros.length} options · ${fmtRange([Math.min(...cals), Math.max(...cals)], ' cal')}`;
                } else summary = 'no options';

                const rows = opts.map(o => {
                    const actions = o.builtin
                        ? action(`hideOption('${o.id}')`, 'Hide', 'hover:text-rose-500')
                        : action(`openPlanOptionForm('${meal}','${o.id}')`, 'Edit', 'hover:text-indigo-600') + action(`deleteOption('${o.id}')`, 'Remove', 'hover:text-rose-500');
                    return `<div class="flex items-start justify-between gap-3">
                        <div class="min-w-0">
                            <p class="text-xs text-slate-700">${escapeHtml(o.name)}${o.onPlan ? '' : ' <span class="text-[10px] font-semibold text-orange-500">off plan</span>'}</p>
                            ${o.detail ? `<p class="text-[11px] text-slate-400">${o.detail}</p>` : ''}
                            <p class="text-[11px] text-slate-400">${macroText(optionMacros(o, date))}</p>
                        </div>
                        <div class="flex gap-2 shrink-0 pt-0.5">${actions}</div>
                    </div>`;
                }).join('');
                const hiddenBuiltins = BUILTIN_OPTIONS.filter(o => o.meal === meal && hiddenOptions.has(o.id));
                const hiddenHtml = hiddenBuiltins.length
                    ? `<p class="text-[11px] text-slate-400">Hidden: ${hiddenBuiltins.map(o => `${escapeHtml(o.name)} ${action(`restoreOption('${o.id}')`, '(restore)', 'hover:text-emerald-600')}`).join(', ')}</p>` : '';
                const form = optionForm?.mode === 'plan' && optionForm.meal === meal
                    ? optionFormHtml()
                    : `<button onclick="openPlanOptionForm('${meal}')" class="text-xs font-semibold text-emerald-600 hover:text-emerald-700">+ Add option</button>`;
                const note = MEAL_NOTES[meal] ? `<p class="text-[11px] text-slate-500">${MEAL_NOTES[meal]}</p>` : '';
                const open = openPlanSections.has(id);
                return `<div class="border border-slate-100 rounded-xl overflow-hidden">
                    <button onclick="togglePlan('${id}')" class="w-full flex justify-between items-center p-3 text-left hover:bg-slate-50 transition-colors">
                        <span class="text-sm font-semibold text-slate-800">${meal === 'Snack' ? 'Snacks' : meal}</span>
                        <div class="flex items-center gap-2 shrink-0 ml-3">
                            <span class="text-xs text-slate-400">${summary}</span>
                            <span id="plan-chevron-${id}" class="text-slate-300 text-[10px] transition-transform duration-200" style="transform:${open ? 'rotate(180deg)' : 'none'}">▼</span>
                        </div>
                    </button>
                    <div id="plan-detail-${id}" class="${open ? '' : 'hidden'} px-3 pb-3 pt-2 border-t border-slate-100 bg-slate-50/50 space-y-2">${note}${rows}${hiddenHtml}${form}</div>
                </div>`;
            });

            const r = planRange(date, currentOptions, hiddenOptions);
            preserveInputs(el, () => {
                el.innerHTML = sections.join('') + `
                    <div class="bg-slate-50 rounded-xl p-3 border border-slate-200">
                        <div class="flex justify-between items-center">
                            <span class="text-sm font-bold text-slate-800">Daily total <span class="text-xs font-normal text-slate-400">(min–max, on-plan options)</span></span>
                            <div class="text-right shrink-0 ml-3">
                                <span class="text-sm font-bold text-slate-800">${fmtRange(r.cal, ' cal')}</span>
                                <span class="text-xs text-slate-500 block">${fmtRange(r.protein, 'g protein')}</span>
                                <span class="text-xs text-slate-500 block">${fmtRange(r.fiber, 'g fiber')}</span>
                            </div>
                        </div>
                    </div>`;
            });
            const goal = document.getElementById('goal-cal-range');
            if (goal) goal.textContent = fmtRange(r.cal, '');
        }

        // ── App init ───────────────────────────────────────────────
        function initUI() {
            renderCalendar([]);
            updateMonthlySummary([]);
            renderWeightChart([]);
            renderTodayTab();
            renderPlanTab();
            setInterval(() => renderTodayTab(), 60000);
        }

        window.undoLog = async (col, docId) => {
            try { await deleteDoc(doc(db, col, docId)); }
            catch(e) { showToast('DB Error: ' + e.message); }
        };

        // Prefills the form from the saved workout; saving overwrites the same doc, so Cancel keeps the original.
        window.editLiftLog = (docId) => {
            const exercises = currentLogs.find(l => l.id === docId)?.exercises || [];
            liftFormValues = {};
            exercises.forEach(ex => {
                if ('dist'   in ex) { liftFormValues[`${ex.id}_dist`]   = ex.dist; }
                else if ('dur' in ex) { liftFormValues[`${ex.id}_sets`] = ex.sets; liftFormValues[`${ex.id}_dur`]  = ex.dur; }
                else if ('weight' in ex) { liftFormValues[`${ex.id}_sets`] = ex.sets; liftFormValues[`${ex.id}_reps`] = ex.reps; liftFormValues[`${ex.id}_weight`] = ex.weight; }
                else { liftFormValues[`${ex.id}_sets`] = ex.sets; liftFormValues[`${ex.id}_reps`] = ex.reps; }
            });
            liftFormOpen = true;
            renderTodayTab();
        };

        window.openLiftForm  = () => { liftFormOpen = true;  renderTodayTab(); };
        window.closeLiftForm = () => { liftFormOpen = false; liftFormValues = {}; renderTodayTab(); };

        window.saveLiftWorkout = async () => {
            if (!currentUser) return;
            const dateStr = todayStr();
            const docId   = `${currentUser.uid}_${dateStr}_workout_session`;
            const v = (id, field, def) => {
                const el = document.getElementById(`lf_${id}_${field}`);
                return el ? (parseFloat(el.value) || 0) : def;
            };
            const exercises = LIFT_PLAN.map(ex => {
                const e = { id: ex.id, name: ex.name };
                if ('dist'   in ex) { e.dist = v(ex.id,'dist',ex.dist);   e.dUnit = ex.dUnit; }
                else if ('dur' in ex) { e.sets = v(ex.id,'sets',ex.sets); e.dur = v(ex.id,'dur',ex.dur); e.dUnit = ex.dUnit; }
                else if ('weight' in ex) { e.sets = v(ex.id,'sets',ex.sets); e.reps = v(ex.id,'reps',ex.reps); e.weight = v(ex.id,'weight',ex.weight); e.wUnit = ex.wUnit; }
                else { e.sets = v(ex.id,'sets',ex.sets); e.reps = v(ex.id,'reps',ex.reps); }
                return e;
            });
            if (!await writeWorkout(todayStr(), 'lift_walk', exercises)) return;
            liftFormOpen = false; liftFormValues = {};
            renderTodayTab();
        };

        async function writeWorkout(dateStr, workoutType, exercises) {
            if (!currentUser) return false;
            const data = { workoutType, date: dateStr, type: 'workout_session', userId: currentUser.uid, timestamp: serverTimestamp() };
            if (exercises) data.exercises = exercises;
            let ok = false;
            await dbOp(async () => {
                validateWrite('workout_checks', data);
                await setDoc(doc(db, 'workout_checks', `${currentUser.uid}_${dateStr}_workout_session`), data);
                showToast(`${WORKOUTS[workoutType].label} logged`);
                ok = true;
            });
            return ok;
        }
        window.saveWorkoutType    = workoutType => writeWorkout(todayStr(), workoutType);
        window.saveWorkoutForDate = (workoutType, year, month, day) => writeWorkout(dateKey(year, month, day), workoutType);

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

            let liftWalkDays = 0, walkDays = 0, restDays = 0;
            let sleepTotal = 0, sleepCount = 0, weightTotal = 0, weightCount = 0;

            const monthPrefix = dateKey(year, month, 1).slice(0, 8);
            logs.forEach(log => {
                if (!log.date?.startsWith(monthPrefix)) return;
                if (log.type === 'sleep')          { sleepTotal  += log.hours;  sleepCount++;  }
                else if (log.type === 'weight')    { weightTotal += log.weight; weightCount++; }
                else if (log.type === 'workout_session') {
                    if (log.workoutType === 'lift_walk') liftWalkDays++;
                    else if (log.workoutType === 'walk') walkDays++;
                    else if (log.workoutType === 'rest') restDays++;
                }
            });

            const stat = (lbl, val, unit) => `
                <div class="bg-slate-50 p-2 rounded-lg border border-slate-100 flex flex-col justify-center">
                    <p class="text-[9px] uppercase font-bold text-slate-400 leading-tight">${lbl}</p>
                    <p class="text-base sm:text-lg font-black text-slate-800">${val}<span class="text-[10px] ml-0.5 font-normal text-slate-500">${unit}</span></p>
                </div>`;

            const avgSleep  = sleepCount  ? (sleepTotal  / sleepCount).toFixed(1)  : '—';
            const avgWeight = weightCount ? (weightTotal / weightCount).toFixed(1) : '—';

            let html = '';
            html += stat('Lift + Walk', liftWalkDays || '—', liftWalkDays ? ' days' : '');
            html += stat('Walk',        walkDays     || '—', walkDays     ? ' days' : '');
            html += stat('Rest',        restDays     || '—', restDays     ? ' days' : '');
            html += stat('Avg Sleep',   avgSleep,  sleepCount  ? ' hrs' : '');
            html += stat('Avg Weight',  avgWeight, weightCount ? ' lbs' : '');
            grid.innerHTML = html;
        }

        // ── Realtime listeners ─────────────────────────────────────
        let unsubscribers = [];

        function setupRealtimeLogs() {
            unsubscribers.forEach(fn => fn());
            unsubscribers = [];

            const loaded = { meals: false, snacks: false, options: false, imported: false };
            let dietLogs = [], workoutLogs = [], legacyLogs = [], sleepLogs = [], weightLogs = [], workoutCheckLogs = [], mealLogs = [], snackLogs = [], extraCalLogs = [];
            const refresh = () => {
                currentLogs = [...dietLogs, ...workoutLogs, ...legacyLogs, ...sleepLogs, ...weightLogs, ...workoutCheckLogs]
                    .sort((a, b) => getMillis(b.timestamp) - getMillis(a.timestamp));
                currentMealLogs = mealLogs;
                currentSnackLogs = snackLogs;
                currentExtraCals = extraCalLogs;
                for (const [fn, arg] of [[renderCalendar, currentLogs], [updateMonthlySummary, currentLogs], [renderWeightChart, currentLogs], [renderWeeklySummary, undefined], [renderTodayTab, undefined], [renderPlanTab, undefined]]) {
                    try { arg !== undefined ? fn(arg) : fn(); } catch(e) { console.error(fn.name + ':', e); }
                }
                if (_activeModal && !_dayEditState) {
                    const m = document.getElementById('dayModal');
                    if (m && !m.classList.contains('hidden')) {
                        try { window.showDayDetails(_activeModal.year, _activeModal.month, _activeModal.day); } catch(e) {}
                    }
                }

                const list = document.getElementById('historyList');
                const historyEntries = [
                    ...currentLogs.filter(l => l.type !== 'workout_check'),
                    ...mealLogs.map(ml => ({ ...ml, _isMeal: true })),
                    ...snackLogs.map(sl => ({ ...sl, _isSnack: true })),
                    ...extraCalLogs.map(e => ({ ...e, _isExtra: true }))
                ].sort((a, b) => getMillis(b.timestamp) - getMillis(a.timestamp)).slice(0, 60);

                if (!historyEntries.length) {
                    list.innerHTML = '<li class="text-slate-400 italic">No history logged yet.</li>';
                    return;
                }
                list.innerHTML = historyEntries.map(log => {
                    const date = getLogDate(log.timestamp).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
                    let text;
                    if      (log._isSnack)          text = `<span class="text-emerald-600 font-medium">✓ Snack ${log.slot}:</span> ${escapeHtml(log.food)}`;
                    else if (log._isMeal)           text = `<span class="${log.followed ? 'text-emerald-600' : 'text-orange-500'} font-medium">${log.followed ? '✓' : '✗'} ${escapeHtml(log.meal)}:</span> ${log.followed ? 'On plan' : 'Off plan'}`;
                    else if (log.type === 'diet')    text = `<span class="text-negative font-medium">Diet Break:</span> ${escapeHtml(log.description)}`;
                    else if (log.type === 'sleep')   text = `<span class="text-blue-500 font-medium">Sleep:</span> ${log.hours} hrs`;
                    else if (log._isExtra)          text = `<span class="text-orange-500 font-medium">+${log.calories} cal unplanned:</span> ${escapeHtml(log.note || '—')}`;
                    else if (log.type === 'weight')  text = `<span class="text-purple-500 font-medium">Weight:</span> ${log.weight} lbs`;
                    else if (log.workoutType) text = `<span class="text-primary font-medium">Workout:</span> ${workoutLabel(log)}`;
                    else text = `<span class="text-primary font-medium">Workout:</span> ${(log.exercises || []).map(e => e.weight ? `${escapeHtml(e.name)} (${e.weight}lbs x ${e.reps})` : `${escapeHtml(e.name)} (${e.value}${e.unit})`).join(', ')}`;
                    return `<li class="p-3 bg-slate-50 rounded-lg border border-slate-100 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-1"><div class="flex-1 text-xs sm:text-sm">${text}</div><div class="text-[10px] text-slate-400 whitespace-nowrap">${date}</div></li>`;
                }).join('');
            };

            const uid = currentUser.uid;
            const q = col => query(collection(db, col), where('userId', '==', uid));
            const normDoc = (d, type) => normalizeLog({ id: d.id, ...d.data() }, type);
            unsubscribers.push(onSnapshot(q('diet_breaks'),    s => { dietLogs         = s.docs.map(d => normDoc(d, 'diet')); refresh(); }));
            unsubscribers.push(onSnapshot(q('workouts'),       s => { workoutLogs      = s.docs.map(d => normDoc(d, 'workout_session')); refresh(); }));
            unsubscribers.push(onSnapshot(q('workout_logs'),   s => { legacyLogs       = s.docs.map(d => normDoc(d, d.data().type ?? 'workout_session')); refresh(); }));
            unsubscribers.push(onSnapshot(q('sleep_logs'),     s => { sleepLogs        = s.docs.map(d => normDoc(d, 'sleep')); refresh(); }));
            unsubscribers.push(onSnapshot(q('weight_logs'),    s => { weightLogs       = s.docs.map(d => normDoc(d, 'weight')); refresh(); }));
            unsubscribers.push(onSnapshot(q('workout_checks'), s => { workoutCheckLogs = s.docs.map(d => normDoc(d, d.data().type ?? 'workout_check')); refresh(); }));
            unsubscribers.push(onSnapshot(q('meal_logs'),      s => { mealLogs         = s.docs.map(d => normDoc(d)); loaded.meals = true; refresh(); importOptionsOnce(); }));
            unsubscribers.push(onSnapshot(q('snack_logs'),     s => { snackLogs        = s.docs.map(d => normDoc(d, 'snack')); loaded.snacks = true; refresh(); importOptionsOnce(); }));
            unsubscribers.push(onSnapshot(q('extra_cal_logs'), s => { extraCalLogs     = s.docs.map(d => normDoc(d, 'extra_cal')); refresh(); }));
            // meal_options holds three kinds of docs: custom options, "hidden" markers for built-ins, and one import marker.
            unsubscribers.push(onSnapshot(q('meal_options'),   s => {
                const docs = s.docs.map(d => ({ id: d.id, ...d.data() }));
                currentOptions = docs.filter(d => d.kind === 'option').map(d => ({ ...d, builtin: false }));
                hiddenOptions  = new Set(docs.filter(d => d.kind === 'hidden').map(d => d.optionId));
                loaded.imported = docs.some(d => d.kind === 'meta' && d.imported);
                loaded.options  = true;
                refresh();
                importOptionsOnce();
            }));

            // One time only: turn what you've eaten before into saved options. Past logs are not changed.
            let importing = false;
            async function importOptionsOnce() {
                if (importing || loaded.imported || !loaded.options || !loaded.meals || !loaded.snacks) return;
                importing = true;
                const existing = new Set(currentOptions.map(o => `${o.meal}|${o.name.toLowerCase()}`));
                const found = optionsFromHistory(mealLogs, snackLogs).filter(o => !existing.has(`${o.meal}|${o.name.toLowerCase()}`));
                const ok = await dbOp(async () => {
                    for (const o of found) {
                        const data = { kind: 'option', ...o, userId: uid, timestamp: serverTimestamp() };
                        validateWrite('meal_options', data);
                        await setDoc(doc(db, 'meal_options', optionDocId(uid, o.meal, o.name)), data);
                    }
                    await setDoc(doc(db, 'meal_options', `${uid}_options_meta`), { kind: 'meta', imported: true, userId: uid, timestamp: serverTimestamp() });
                });
                if (ok && found.length) showToast(`Added ${found.length} option${found.length === 1 ? '' : 's'} from your history — see the Plan tab`);
                if (!ok) importing = false;
            }
        }

        window.saveMealLog = async (mealName, followed, { notes = '', cal = null, protein = null, fiber = null, variant = null, optionId = null, optionName = null } = {}) => {
            if (!currentUser) return;
            const dateStr = todayStr();
            const docId   = `${currentUser.uid}_${dateStr}_${mealName.replace(/\s+/g,'_')}`;
            const macros  = mealMacros({ meal: mealName, date: dateStr, followed, variant: variant ?? undefined, optionId: optionId ?? undefined, cal: cal ?? undefined, protein: protein ?? undefined, fiber: fiber ?? undefined });
            const data    = { meal: mealName, date: dateStr, followed, notes, userId: currentUser.uid, timestamp: serverTimestamp(), ...macros };
            if (variant)    data.variant    = variant;
            if (optionId)   data.optionId   = optionId;
            if (optionName) data.optionName = optionName;
            const ref = doc(db, 'meal_logs', docId);
            await dbOp(async () => {
                validateWrite('meal_logs', data);
                await setDoc(ref, data);
                const label = followed ? `${mealName}${optionName ? ' · ' + optionName : ''} ✓` : `${mealName} logged`;
                showToast(label, () => deleteDoc(ref));
            });
        };

        // Logs a saved option (built-in or custom) as today's meal. Custom options store a copy of their macros.
        window.logOption = async (idOrOption) => {
            const o = typeof idOrOption === 'string' ? findOption(idOrOption) : idOrOption;
            if (!o) return;
            const macros = o.builtin ? {} : { cal: o.cal, protein: o.protein, fiber: o.fiber };
            await saveMealLog(o.meal, o.onPlan, { ...macros, variant: o.variant, optionId: o.id, optionName: o.name, notes: o.onPlan ? '' : o.name });
        };

        window.startOffPlanEntry = (mealName) => { offPlanPendingMeal = mealName; optionForm = null; renderTodayTab(); };

        window.saveOffPlanMeal = async (mealName) => {
            const notes   = document.getElementById('offPlanInput')?.value.trim() ?? '';
            const num     = id => { const v = parseFloat(document.getElementById(id)?.value); return isFinite(v) && v >= 0 ? v : null; };
            const keep    = document.getElementById('offPlanSave')?.checked;
            const macros  = { cal: num('offPlanCal'), protein: num('offPlanProtein'), fiber: num('offPlanFiber') };
            if (keep && !notes) return showToast('Add a name to save it as an option.');
            offPlanPendingMeal = null;
            if (keep) {
                const opt = await saveOption({ meal: mealName, name: notes, cal: macros.cal ?? planFor(mealName, todayStr()).cal, protein: macros.protein ?? 0, fiber: macros.fiber ?? 0, onPlan: false });
                if (opt) return logOption(opt);
            }
            await saveMealLog(mealName, false, { notes, ...macros });
        };

        window.skipOffPlanNote = async (mealName) => {
            offPlanPendingMeal = null;
            await saveMealLog(mealName, false);
        };

        // ── Saved options ──
        async function saveOption({ id, meal, name, cal, protein, fiber, onPlan }) {
            if (!currentUser) return null;
            const clash = optionsFor(meal, currentOptions).find(o => o.name.toLowerCase() === name.toLowerCase() && o.id !== id);
            if (clash) { showToast(`"${name}" is already an option`); return null; }
            const optId = id ?? optionDocId(currentUser.uid, meal, name);
            const data  = { kind: 'option', meal, name, cal, protein, fiber, onPlan, userId: currentUser.uid, timestamp: serverTimestamp() };
            const ok = await dbOp(async () => {
                validateWrite('meal_options', data);
                await setDoc(doc(db, 'meal_options', optId), data);
            });
            return ok ? { ...data, id: optId, builtin: false } : null;
        }

        const rerenderForms = () => { renderTodayTab(); renderPlanTab(); };
        window.openOptionForm     = (meal, slot) => { optionForm = { meal, slot, mode: 'log' }; offPlanPendingMeal = null; rerenderForms(); };
        window.openPlanOptionForm = (meal, editId) => { optionForm = { meal, mode: 'plan', editId }; rerenderForms(); };
        window.closeOptionForm    = () => { optionForm = null; rerenderForms(); };

        window.submitOptionForm = async () => {
            const f = optionForm;
            if (!f) return;
            const val  = id => document.getElementById(id)?.value.trim() ?? '';
            const num  = id => { const v = parseFloat(val(id)); return isFinite(v) && v >= 0 ? v : null; };
            const name = val('of_name');
            const cal  = num('of_cal');
            if (!name) return showToast('Give the option a name.');
            if (cal == null) return showToast('Enter the calories.');
            const opt = await saveOption({ id: f.editId, meal: f.meal, name, cal, protein: num('of_protein') ?? 0, fiber: num('of_fiber') ?? 0, onPlan: !!document.getElementById('of_onplan')?.checked });
            if (!opt) return;
            optionForm = null;
            if (f.mode === 'log') await (f.meal === 'Snack' ? saveSnackLog(f.slot, opt) : logOption(opt));
            else showToast(`${f.editId ? 'Updated' : 'Added'} ${name}`);
            rerenderForms();
        };

        const hiddenDocId = id => `${currentUser.uid}_hidden_${slugify(id)}`;
        window.hideOption = id => currentUser && dbOp(() => setDoc(doc(db, 'meal_options', hiddenDocId(id)), { kind: 'hidden', optionId: id, userId: currentUser.uid }));
        window.restoreOption = id => currentUser && dbOp(() => deleteDoc(doc(db, 'meal_options', hiddenDocId(id))));
        window.deleteOption = id => {
            const o = findOption(id);
            if (!o || o.builtin || !confirm(`Remove "${o.name}"? Days you already logged keep their numbers.`)) return;
            return dbOp(() => deleteDoc(doc(db, 'meal_options', id)));
        };

        window.saveExtraCals = async () => {
            if (!currentUser) return;
            const calories = parseInt(document.getElementById('extraCalAmount')?.value);
            if (!isFinite(calories) || calories <= 0) return showToast('Enter calories amount.');
            const note    = document.getElementById('extraCalNote')?.value.trim() || '';
            const dateStr = todayStr();
            await dbOp(async () => {
                validateWrite('extra_cal_logs', { calories, date: dateStr, userId: currentUser.uid });
                await addDoc(collection(db, 'extra_cal_logs'), { calories, note, date: dateStr, userId: currentUser.uid, timestamp: serverTimestamp() });
                document.getElementById('extraCalNote').value   = '';
                document.getElementById('extraCalAmount').value = '';
                showToast(`+${calories} cal logged!`);
            });
        };

        window.saveSnackLog = async (slot, idOrOption) => {
            if (!currentUser) return;
            const o = typeof idOrOption === 'string' ? findOption(idOrOption) : idOrOption;
            if (!o) return;
            const dateStr = todayStr();
            const docId   = `${currentUser.uid}_${dateStr}_snack${slot}`;
            const ref = doc(db, 'snack_logs', docId);
            await dbOp(async () => {
                const snackData = { slot, food: o.name, optionId: o.id, ...optionMacros(o, dateStr), date: dateStr, userId: currentUser.uid, timestamp: serverTimestamp() };
                validateWrite('snack_logs', snackData);
                await setDoc(ref, snackData);
                showToast(`Snack ${slot}: ${o.name}`, () => deleteDoc(ref));
            });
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
        window.closeDayModal = () => { document.getElementById('dayModal').classList.add('hidden'); _activeModal = null; };

        let _dayEditState = null;
        let _activeModal  = null;
        window.editDayRow = (type, docId, year, month, day) => {
            if (type === 'meal') {
                const ml = currentMealLogs.find(l => l.id === docId);
                _dayEditState = { type, docId, year, month, day, data: ml ? { cal: ml.cal, protein: ml.protein, fiber: ml.fiber, notes: ml.notes, meal: ml.meal, followed: ml.followed } : {} };
            } else if (type === 'sleep') {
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
            if (type === 'meal') {
                const calVal = document.getElementById('deCalEdit')?.value;
                const proVal = document.getElementById('deProteinEdit')?.value;
                const fibVal = document.getElementById('deFiberEdit')?.value;
                const notesVal = document.getElementById('deNotesEdit')?.value.trim() ?? '';
                const cal = calVal !== '' && calVal != null ? parseInt(calVal) : undefined;
                const protein = proVal !== '' && proVal != null ? parseInt(proVal) : undefined;
                const fiber = fibVal !== '' && fibVal != null ? parseInt(fibVal) : undefined;
                const existing = currentMealLogs.find(l => l.id === docId);
                if (existing) {
                    const update = { ...existing };
                    if (cal != null && !isNaN(cal)) update.cal = cal;
                    if (protein != null && !isNaN(protein)) update.protein = protein;
                    if (fiber != null && !isNaN(fiber)) update.fiber = fiber;
                    update.notes = notesVal;
                    update.timestamp = serverTimestamp();
                    delete update.id;
                    await dbOp(() => setDoc(doc(db, 'meal_logs', docId), update));
                }
            } else if (type === 'sleep') {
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

            const tdee = getActualTDEE(dateStr);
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

            // Meals
            MEALS.forEach(m => {
                const ml = currentMealLogs.find(l => l.date === dateStr && l.meal === m.name);
                if (!ml) return;
                if (m.name === DRINK) {
                    addRow('Daily Drink', drinkLabel(ml), true);
                } else {
                    const { cal: mCal, protein: mPro, fiber: mFib } = mealMacros(ml);
                    const mStatus = ml.followed ? `On plan${optionSuffix(ml)}` : 'Off plan';
                    const mProStr = !ml.followed ? `${mPro ? ` · ${mPro}g protein` : ''}${mFib ? ` · ${mFib}g fiber` : ''}` : '';
                    const mEditFn = !ml.followed ? `editDayRow('meal','${ml.id}',${year},${month},${day})` : null;
                    addRow(m.name, `${mStatus} · ${mCal} cal${mProStr}`, ml.followed, mEditFn);
                }
            });

            // Snacks
            [1, 2].forEach(slot => {
                const sl = currentSnackLogs.find(l => l.date === dateStr && l.slot === slot);
                if (!sl) return;
                addRow(`Snack ${slot}`, `${escapeHtml(sl.food)} · ${snackMacros(sl).cal} cal`, true);
            });

            // Extra (unplanned) calories
            const extras = currentExtraCals.filter(e => e.date === dateStr);
            if (extras.length) {
                const total = extras.reduce((s, e) => s + (e.calories || 0), 0);
                extras.forEach(e => addRow('Unplanned', `${e.note ? escapeHtml(e.note) + ' · ' : ''}${e.calories} cal`, false));
                if (extras.length > 1) addRow('Unplanned total', `+${total} cal`, false);
            }

            // Workout
            const wLog = findWorkout(dateStr);
            if (wLog) {
                addRow('Workout', workoutLabel(wLog), true, `undoLog('workout_checks','${wLog.id}')`, 'Change');
                if (wLog.exercises) {
                    wLog.exercises.forEach(ex => {
                        let detail;
                        if ('dist'   in ex) detail = `${ex.dist} ${ex.dUnit}`;
                        else if ('dur' in ex) detail = `${ex.sets}×${ex.dur} ${ex.dUnit}`;
                        else if ('weight' in ex && ex.weight) detail = `${ex.sets}×${ex.reps} @ ${ex.weight} ${ex.wUnit}`;
                        else detail = `${ex.sets}×${ex.reps}`;
                        addRow(ex.name, detail, true);
                    });
                }
            } else {
                const btn = (type, label) => `<button onclick="saveWorkoutForDate('${type}',${year},${month},${day})" class="flex-1 py-1.5 rounded-lg border-2 border-slate-200 text-xs font-semibold text-slate-500 hover:border-emerald-300 hover:text-emerald-600 transition-colors">${label}</button>`;
                rows.push(`<div class="p-3 bg-slate-50 border border-slate-100 rounded-xl">
                    <p class="text-sm font-semibold text-slate-800 mb-2">Workout</p>
                    <div class="flex gap-2">${btn('lift_walk','Lift + Walk')}${btn('walk','Walk')}${btn('rest','Rest')}</div>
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
                                <span>Burned <span class="font-semibold text-slate-700">${tdee}</span></span>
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
                if (type === 'meal') {
                    editFormHtml = `<div class="p-3 bg-orange-50 border border-orange-200 rounded-xl mb-2 space-y-2">
                        <p class="text-xs font-bold text-orange-700 uppercase tracking-wide">Edit ${data.meal || 'meal'}</p>
                        <div class="flex gap-2"><label class="text-xs text-slate-500 w-20 shrink-0 self-center">Calories</label><input id="deCalEdit" type="number" value="${data.cal ?? ''}" min="0" class="flex-1 p-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-300"></div>
                        <div class="flex gap-2"><label class="text-xs text-slate-500 w-20 shrink-0 self-center">Protein (g)</label><input id="deProteinEdit" type="number" value="${data.protein ?? ''}" min="0" class="flex-1 p-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-300"></div>
                        <div class="flex gap-2"><label class="text-xs text-slate-500 w-20 shrink-0 self-center">Fiber (g)</label><input id="deFiberEdit" type="number" value="${data.fiber ?? ''}" min="0" class="flex-1 p-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-300"></div>
                        <div class="flex gap-2"><label class="text-xs text-slate-500 w-20 shrink-0 self-center">Notes</label><input id="deNotesEdit" type="text" value="${escapeHtml(data.notes || '')}" class="flex-1 p-1.5 border border-slate-300 rounded-lg text-sm bg-white focus:outline-none focus:ring-2 focus:ring-orange-300"></div>
                        <div class="flex gap-2 pt-1"><button onclick="saveDayEdit()" class="flex-1 py-1.5 bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold rounded-lg">Save</button><button onclick="cancelDayEdit(${year},${month},${day})" class="flex-1 py-1.5 border border-slate-200 text-slate-500 text-xs rounded-lg hover:bg-slate-100">Cancel</button></div>
                    </div>`;
                } else if (type === 'sleep') {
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
    