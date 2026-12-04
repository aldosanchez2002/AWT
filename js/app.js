        import { initializeApp, getApps, getApp } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-app.js";
        import { getAuth, signInAnonymously, onAuthStateChanged } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-auth.js";
        import { getFirestore, collection, addDoc, doc, setDoc, onSnapshot, serverTimestamp, query, where, getDocs, deleteDoc, updateDoc } from "https://www.gstatic.com/firebasejs/11.6.1/firebase-firestore.js";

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

        const MEALS = [
            { name: 'Breakfast',        what: '3–4 eggs, smoked salmon, 1 fruit, 1 cup roast veg', cal: '~680', protein: '~45g', start: 6,  end: 11 },
            { name: 'Lunch',            what: 'Big salad + 10 oz arrachera',                        cal: '~925', protein: '~95g', start: 11, end: 17 },
            { name: 'Dinner',           what: '1 cup white rice, ½ chicken breast, ½ cup broccoli', cal: '~525', protein: '~42g', start: 17, end: 21 },
            { name: 'After-dinner shake', what: '1.5 cups 2% milk + 1 scoop ON protein',            cal: '300',  protein: '36g',  start: 21, end: 24 }
        ];

        const LIFT_DAYS = new Set([0, 1, 3, 5]); // Sun Mon Wed Fri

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
        const SNACK_OPTIONS = [
            { name: 'Carrots',      cal: 25,  protein: 1  },
            { name: 'Cheese Stick', cal: 80,  protein: 7  },
            { name: 'Greek Yogurt', cal: 110, protein: 11 },
            { name: '10 Almonds',   cal: 70,  protein: 3  },
            { name: '1 Oreo',       cal: 53,  protein: 0  },
        ];
        const SNACK_CAL_ALL     = Object.fromEntries(SNACK_OPTIONS.map(s => [s.name, s.cal]));
        const SNACK_PROTEIN_ALL = Object.fromEntries(SNACK_OPTIONS.map(s => [s.name, s.protein]));
        const MEAL_PROTEINS  = { 'Breakfast': 45, 'Lunch': 95, 'Dinner': 42 };
        const DRINK_PROTEINS = { shake: 36, latte: 8, skip: 0 };
        let offPlanPendingMeal = null;
        const MEAL_CALS  = { 'Breakfast': 680, 'Lunch': 925, 'Dinner': 525 };
        const DRINK_CALS = { shake: 300, latte: 107, skip: 0 };
        const getTDEE       = dow => LIFT_DAYS.has(dow) ? 2900 : dow === 2 ? 2500 : 2750;
        const getActualTDEE = dateStr => {
            const wLog = currentLogs.find(l => l.type === 'workout_session' && l.date === dateStr);
            if (wLog) return wLog.workoutType === 'lift_walk' ? 2900 : wLog.workoutType === 'walk' ? 2750 : 2500;
            const [y, m, d] = dateStr.split('-').map(Number);
            return getTDEE(new Date(y, m - 1, d).getDay());
        };
        const padDate    = s => { if (!s) return s; const [y,m,d] = s.split('-').map(Number); return `${y}-${String(m).padStart(2,'0')}-${String(d).padStart(2,'0')}`; };
        const todayStr   = () => { const d = new Date(); return `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`; };
        const dbOp       = async (fn) => { try { await fn(); } catch(e) { showToast('DB Error: ' + e.message); } };
        /** @param {string} dateStr @returns {{ calsIn: number, proteinIn: number }} */
        const calcDayTotals = (dateStr) => {
            let calsIn = 0, proteinIn = 0;
            currentMealLogs.filter(ml => ml.date === dateStr).forEach(ml => {
                if (ml.meal === 'After-dinner shake') {
                    const choice = ml.choice ?? (ml.followed ? 'shake' : 'skip');
                    calsIn    += ml.cal     ?? DRINK_CALS[choice]    ?? 0;
                    proteinIn += ml.protein ?? DRINK_PROTEINS[choice] ?? 0;
                } else {
                    calsIn    += ml.cal     ?? (ml.followed ? (MEAL_CALS[ml.meal]     ?? 0) : 0);
                    proteinIn += ml.protein ?? (ml.followed ? (MEAL_PROTEINS[ml.meal] ?? 0) : 0);
                }
            });
            currentSnackLogs.filter(sl => sl.date === dateStr).forEach(sl => {
                calsIn    += SNACK_CAL_ALL[sl.food]     ?? 0;
                proteinIn += SNACK_PROTEIN_ALL[sl.food] ?? 0;
            });
            currentExtraCals.filter(e => e.date === dateStr).forEach(e => { calsIn += e.calories || 0; });
            return { calsIn, proteinIn };
        };
        const progressBar = (value, max, colorClass) =>
            `<div class="w-full bg-slate-100 rounded-full h-2"><div class="${colorClass} h-2 rounded-full transition-all" style="width:${Math.min(100, Math.round(value / max * 100))}%"></div></div>`;

        const getLogDate = (ts) => {
            if (!ts) return new Date();
            if (typeof ts.toDate === 'function') return ts.toDate();
            if (typeof ts.seconds === 'number') return new Date(ts.seconds * 1000);
            return (typeof ts === 'number' || typeof ts === 'string') ? new Date(ts) : new Date();
        };

        const getMillis = (ts) => {
            if (!ts) return Date.now();
            if (typeof ts.toMillis === 'function') return ts.toMillis();
            if (typeof ts.seconds === 'number') return ts.seconds * 1000;
            return (typeof ts === 'number' || typeof ts === 'string') ? new Date(ts).getTime() : Date.now();
        };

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
        function completedItem(label, value, success, editFn) {
            const bg   = success ? 'bg-emerald-50 border-emerald-100' : 'bg-orange-50 border-orange-100';
            const icon = success ? '✓' : '✗';
            const ic   = success ? 'text-emerald-500' : 'text-orange-500';
            const vc   = success ? 'text-slate-500'   : 'text-orange-600';
            const editBtn = editFn ? `<button onclick="${editFn}" class="text-[11px] text-slate-400 hover:text-slate-600 shrink-0 px-1 transition-colors">Edit</button>` : '';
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
            const { calsIn, proteinIn } = calcDayTotals(dateStr);
            const proteinTarget = 160;
            if (calsIn === 0 && proteinIn === 0) { el.innerHTML = ''; return; }
            const net      = calsIn - tdee;
            const netLabel = (net > 0 ? '+' : '') + net;
            const calColor = net <= 0 ? 'text-emerald-600' : 'text-rose-500';
            const calBar   = net <= 0 ? 'bg-emerald-400' : 'bg-rose-400';
            const proColor = proteinIn >= proteinTarget ? 'text-emerald-600' : 'text-amber-500';
            const proBar   = proteinIn >= proteinTarget ? 'bg-emerald-400' : 'bg-amber-400';
            el.innerHTML = `
                <div class="bg-white p-4 rounded-xl border border-slate-200 shadow-sm space-y-3">
                    <div>
                        <div class="flex justify-between text-xs mb-1">
                            <span class="text-slate-500 font-medium">Calories <span class="font-bold text-slate-700">${calsIn}</span> / ${tdee}</span>
                            <span class="font-semibold ${calColor}">${netLabel} cal</span>
                        </div>
                        ${progressBar(calsIn, tdee, calBar)}
                    </div>
                    <div>
                        <div class="flex justify-between text-xs mb-1">
                            <span class="text-slate-500 font-medium">Protein <span class="font-bold text-slate-700">${proteinIn}g</span> / ~${proteinTarget}g</span>
                            <span class="font-semibold ${proColor}">${proteinIn >= proteinTarget ? 'Goal met!' : `${proteinTarget - proteinIn}g to go`}</span>
                        </div>
                        ${progressBar(proteinIn, proteinTarget, proBar)}
                    </div>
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
            const fmt  = d => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
            const weekDates = new Set(days.map(fmt));
            // Meal adherence
            let mealsOnPlan = 0, mealsLogged = 0;
            currentMealLogs.filter(ml => weekDates.has(ml.date) && ml.meal !== 'After-dinner shake').forEach(ml => { mealsLogged++; if (ml.followed) mealsOnPlan++; });
            // Avg deficit + avg protein
            const dailyNets = [], dailyProteins = [];
            days.forEach(d => {
                if (d > today) return;
                const { calsIn, proteinIn } = calcDayTotals(fmt(d));
                if (calsIn === 0 && proteinIn === 0) return;
                if (calsIn > 0) dailyNets.push(calsIn - getActualTDEE(fmt(d)));
                if (proteinIn > 0) dailyProteins.push(proteinIn);
            });
            const avgNet = dailyNets.length ? Math.round(dailyNets.reduce((a,b)=>a+b,0)/dailyNets.length) : null;
            const avgProtein = dailyProteins.length ? Math.round(dailyProteins.reduce((a,b)=>a+b,0)/dailyProteins.length) : null;
            // Protein streak (consecutive days ≥160g going back from today)
            let proteinStreak = 0;
            const checkDate = new Date(today);
            for (let i = 0; i < 90; i++) {
                const { proteinIn } = calcDayTotals(fmt(checkDate));
                if (proteinIn < 160) break;
                proteinStreak++;
                checkDate.setDate(checkDate.getDate() - 1);
            }
            // Workouts
            const wLogs = currentLogs.filter(l => l.type === 'workout_session' && weekDates.has(l.date));
            const liftDays = wLogs.filter(w => w.workoutType === 'lift_walk').length;
            const walkDays = wLogs.filter(w => w.workoutType === 'walk').length;
            const restDays = wLogs.filter(w => w.workoutType === 'rest').length;
            // Sleep
            const sleepLogs = currentLogs.filter(l => l.type === 'sleep' && weekDates.has(l.date ?? fmt(getLogDate(l.timestamp))));
            const avgSleep = sleepLogs.length ? (sleepLogs.reduce((s,l)=>s+l.hours,0)/sleepLogs.length).toFixed(1) : null;
            if (mealsLogged === 0 && wLogs.length === 0 && !avgSleep) { el.innerHTML = ''; return; }
            const netColor = avgNet == null ? 'text-slate-400' : avgNet <= 0 ? 'text-emerald-600' : 'text-rose-500';
            const netLabel = avgNet == null ? '—' : (avgNet > 0 ? '+' : '') + avgNet + ' cal';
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
                        ${tile('Protein streak', proteinStreak ? `${proteinStreak}d` : '—', proteinStreak ? '≥160g days in a row' : 'no streak yet', streakColor)}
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
                done.push(completedItem('Sleep', `${sleepLogged.hours} hrs${sleepOk ? '' : ' ⚠ under 7h'}`, sleepOk, `undoLog('sleep_logs','${sleepLogged.id}')`));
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
                done.push(completedItem('Weigh In', `${weightLogged.weight} lbs`, true, `undoLog('weight_logs','${weightLogged.id}')`));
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

            // ── Snacks — 2 per day, any time, pick from 3 options ──
            [1, 2].forEach(slot => {
                const snackLog = currentSnackLogs.find(l => l.date === dateStr && l.slot === slot);
                if (snackLog) {
                    const sCal = snackLog.cal ?? SNACK_CAL_ALL[snackLog.food];
                    done.push(completedItem(`Snack ${slot}`, sCal != null ? `${snackLog.food} · ${sCal} cal` : snackLog.food, true, `undoLog('snack_logs','${snackLog.id}')`));
                } else {
                    const btns = SNACK_OPTIONS.map(s =>
                        `<button onclick="saveSnackLog(${slot},'${s.name}')" class="px-2.5 py-1.5 rounded-lg border-2 border-slate-200 text-xs font-semibold text-slate-500 hover:border-emerald-300 hover:text-emerald-600 transition-colors whitespace-nowrap">${s.name}</button>`
                    ).join('');
                    active.push(`
                        <div class="p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
                            <p class="text-sm font-semibold text-slate-800 mb-2">Snack ${slot}</p>
                            <div class="flex flex-wrap gap-2">${btns}</div>
                        </div>`);
                }
            });

            // ── Meals — always interactive; lighter styling before window opens ──
            MEALS.forEach(m => {
                if (m.name === 'After-dinner shake') return; // handled separately below
                const mealLog = currentMealLogs.find(l => l.date === dateStr && l.meal === m.name);
                if (mealLog) {
                    const offCalStr = mealLog.cal != null ? ` · ${mealLog.cal} cal` : '';
                    const val = mealLog.followed ? `On plan · ${m.cal} cal` : `Off plan${mealLog.notes ? ' · ' + mealLog.notes : ''}${offCalStr}`;
                    done.push(completedItem(m.name, val, mealLog.followed, `undoLog('meal_logs','${mealLog.id}')`));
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
                                <input type="number" id="offPlanProtein" value="${MEAL_PROTEINS[m.name] || 0}" min="0"
                                    class="flex-1 p-2 border border-slate-300 rounded-lg bg-white text-sm text-center focus:outline-none focus:ring-2 focus:ring-orange-300">
                            </div>
                            <div class="flex gap-2">
                                <button onclick="saveOffPlanMeal('${m.name}')" class="flex-1 py-1.5 bg-orange-500 hover:bg-orange-600 text-white text-xs font-semibold rounded-lg transition-colors">Save</button>
                                <button onclick="skipOffPlanNote('${m.name}')" class="flex-1 py-1.5 border border-slate-200 text-slate-500 text-xs font-semibold rounded-lg hover:bg-slate-100 transition-colors">Skip note</button>
                            </div>
                        </div>`);
                } else {
                    const on  = `<button onclick="saveMealLog('${m.name}',true)"             class="flex-1 py-1.5 rounded-lg border-2 border-slate-200 text-xs font-semibold text-slate-500 hover:border-emerald-300 hover:text-emerald-600 transition-colors">✓ On plan</button>`;
                    const off = `<button onclick="startOffPlanEntry('${m.name}')" class="flex-1 py-1.5 rounded-lg border-2 border-slate-200 text-xs font-semibold text-slate-500 hover:border-red-300 hover:text-red-500 transition-colors">✗ Off plan</button>`;
                    if (hour >= m.start) {
                        active.push(`
                            <div class="flex items-center gap-3 p-3 bg-white border border-slate-200 shadow-sm rounded-xl">
                                <div class="flex-1 min-w-0">
                                    <p class="text-sm font-semibold text-slate-800">${m.name}</p>
                                    <p class="text-xs text-slate-400">${fmt(m.start)}–${fmt(m.end)}</p>
                                </div>
                                <div class="flex gap-2 shrink-0">${on}${off}</div>
                            </div>`);
                    } else {
                        future.push(`
                            <div class="flex items-center gap-3 p-3 bg-slate-50 border border-slate-200 rounded-xl">
                                <div class="flex-1 min-w-0">
                                    <p class="text-sm font-semibold text-slate-600">${m.name}</p>
                                    <p class="text-xs text-slate-400">${fmt(m.start)}–${fmt(m.end)}</p>
                                </div>
                                <div class="flex gap-2 shrink-0">${on}${off}</div>
                            </div>`);
                    }
                }
            });

            // ── Daily Drink — pick any time ──
            const eveningDrinkLog = currentMealLogs.find(l => l.date === dateStr && l.meal === 'After-dinner shake');
            if (eveningDrinkLog) {
                const choiceLabel = eveningDrinkLog.choice === 'shake' ? 'Protein Shake · 300 cal'
                                  : eveningDrinkLog.choice === 'latte' ? 'Vanilla Latte · 107 cal'
                                  : 'Skipped';
                done.push(completedItem('Daily Drink', choiceLabel, true, `undoLog('meal_logs','${eveningDrinkLog.id}')`));
            } else {
                const drinkBtns = [
                    `<button onclick="saveEveningDrink('shake')" class="px-2.5 py-1.5 rounded-lg border-2 border-slate-200 text-xs font-semibold text-slate-500 hover:border-emerald-300 hover:text-emerald-600 transition-colors whitespace-nowrap">Protein Shake</button>`,
                    `<button onclick="saveEveningDrink('latte')" class="px-2.5 py-1.5 rounded-lg border-2 border-slate-200 text-xs font-semibold text-slate-500 hover:border-amber-300 hover:text-amber-600 transition-colors whitespace-nowrap">Vanilla Latte</button>`,
                    `<button onclick="saveEveningDrink('skip')"  class="px-2.5 py-1.5 rounded-lg border-2 border-slate-200 text-xs font-semibold text-slate-500 hover:border-slate-400 hover:text-slate-600 transition-colors whitespace-nowrap">Skip</button>`,
                ].join('');
                active.push(`
                    <div class="p-3 bg-white rounded-xl border border-slate-200 shadow-sm">
                        <p class="text-sm font-semibold text-slate-800 mb-2">Daily Drink</p>
                        <div class="flex flex-wrap gap-2">${drinkBtns}</div>
                    </div>`);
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
                        <input type="text" id="extraCalNote" placeholder="What was it?" class="flex-1 p-2 border border-slate-300 rounded-lg bg-slate-50 text-sm focus:outline-none focus:ring-2 focus:ring-orange-300">
                        <input type="number" id="extraCalAmount" placeholder="cal" min="1" class="w-16 p-2 border border-slate-300 rounded-lg bg-slate-50 text-center text-sm focus:outline-none focus:ring-2 focus:ring-orange-300">
                        <button onclick="saveExtraCals()" class="px-3 py-2 bg-orange-500 hover:bg-orange-600 text-white text-sm font-medium rounded-lg transition-colors">Add</button>
                    </div>
                </div>`);

            // ── Workout — 3-option daily picker ──
            const workoutLog = currentLogs.find(l => l.type === 'workout_session' && l.date === dateStr);
            if (workoutLog) {
                const wtLabels = { lift_walk: 'Lift + Walk', walk: 'Walk', rest: 'Rest' };
                if (workoutLog.workoutType === 'lift_walk') _liftEditCache[workoutLog.id] = workoutLog.exercises || [];
                const editFn = workoutLog.workoutType === 'lift_walk'
                    ? `editLiftLog('${workoutLog.id}')`
                    : `undoLog('workout_checks','${workoutLog.id}')`;
                done.push(completedItem('Workout', wtLabels[workoutLog.workoutType] ?? workoutLog.workoutType, true, editFn));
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

            // Preserve any in-progress input values across re-render
            const prevSleep      = document.getElementById('sleepInput')?.value;
            const prevWeight     = document.getElementById('weightInput')?.value;
            const prevOffPlan        = document.getElementById('offPlanInput')?.value;
            const prevOffPlanCal     = document.getElementById('offPlanCal')?.value;
            const prevOffPlanProtein = document.getElementById('offPlanProtein')?.value;
            const prevExtraNote  = document.getElementById('extraCalNote')?.value;
            const prevExtraAmt   = document.getElementById('extraCalAmount')?.value;

            const upnextList       = document.getElementById('upnext-list');
            const completedList    = document.getElementById('completed-list');
            const completedSection = document.getElementById('completed-section');

            upnextList.innerHTML    = upNextHtml;
            completedList.innerHTML = done.join('');
            completedSection.classList.toggle('hidden', done.length === 0);

            if (prevSleep     && document.getElementById('sleepInput'))     document.getElementById('sleepInput').value     = prevSleep;
            if (prevWeight    && document.getElementById('weightInput'))    document.getElementById('weightInput').value    = prevWeight;
            if (prevOffPlan        && document.getElementById('offPlanInput'))    document.getElementById('offPlanInput').value    = prevOffPlan;
            if (prevOffPlanCal     && document.getElementById('offPlanCal'))      document.getElementById('offPlanCal').value      = prevOffPlanCal;
            if (prevOffPlanProtein && document.getElementById('offPlanProtein'))  document.getElementById('offPlanProtein').value  = prevOffPlanProtein;
            if (prevExtraNote && document.getElementById('extraCalNote'))   document.getElementById('extraCalNote').value   = prevExtraNote;
            if (prevExtraAmt  && document.getElementById('extraCalAmount')) document.getElementById('extraCalAmount').value = prevExtraAmt;

            renderTodayStats(dateStr, getActualTDEE(dateStr));
        }

        // ── App init ───────────────────────────────────────────────
        function initUI() {
            renderCalendar([]);
            updateMonthlySummary([]);
            renderWeightChart([]);
            renderTodayTab();
            setInterval(() => renderTodayTab(), 60000);
        }

        const _liftEditCache = {};

        window.undoLog = async (col, docId) => {
            try { await deleteDoc(doc(db, col, docId)); }
            catch(e) { showToast('DB Error: ' + e.message); }
        };

        window.editLiftLog = async (docId) => {
            const exercises = _liftEditCache[docId] || [];
            exercises.forEach(ex => {
                if ('dist'   in ex) { liftFormValues[`${ex.id}_dist`]   = ex.dist; }
                else if ('dur' in ex) { liftFormValues[`${ex.id}_sets`] = ex.sets; liftFormValues[`${ex.id}_dur`]  = ex.dur; }
                else if ('weight' in ex) { liftFormValues[`${ex.id}_sets`] = ex.sets; liftFormValues[`${ex.id}_reps`] = ex.reps; liftFormValues[`${ex.id}_weight`] = ex.weight; }
                else { liftFormValues[`${ex.id}_sets`] = ex.sets; liftFormValues[`${ex.id}_reps`] = ex.reps; }
            });
            liftFormOpen = true;
            try { await deleteDoc(doc(db, 'workout_checks', docId)); }
            catch(e) { showToast('DB Error: ' + e.message); }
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
            await dbOp(async () => {
                await setDoc(doc(db, 'workout_checks', docId), { workoutType: 'lift_walk', exercises, date: dateStr, type: 'workout_session', userId: currentUser.uid, timestamp: serverTimestamp() });
                liftFormOpen = false; liftFormValues = {};
                showToast('Lift + Walk logged!');
            });
        };

        window.saveWorkoutType = async (workoutType) => {
            if (!currentUser) return;
            const dateStr = todayStr();
            const docId   = `${currentUser.uid}_${dateStr}_workout_session`;
            const labels  = { walk: 'Walk logged!', rest: 'Rest day logged.' };
            await dbOp(async () => {
                await setDoc(doc(db, 'workout_checks', docId), { workoutType, date: dateStr, type: 'workout_session', userId: currentUser.uid, timestamp: serverTimestamp() });
                showToast(labels[workoutType] ?? 'Workout logged!');
            });
        };

        // ── Weight Trend Chart ────────────────────────────────────
        let weightChartInstance = null;
        function renderWeightChart(logs) {
            const canvas   = document.getElementById('weightChart');
            const emptyMsg = document.getElementById('weightChartEmpty');
            if (!canvas) return;

            // One entry per day (latest reading wins)
            const byDate = {};
            logs.filter(l => l.type === 'weight').forEach(l => {
                const d = getLogDate(l.timestamp);
                const key = `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
                if (!byDate[key] || getMillis(l.timestamp) > getMillis(byDate[key].ts)) {
                    byDate[key] = { weight: l.weight, ts: l.timestamp };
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

            const displayLabels = labels.map(l => {
                const [y, m, d] = l.split('-').map(Number);
                return new Date(y, m - 1, d).toLocaleDateString('en-US', { month: 'short', day: 'numeric' });
            });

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

            logs.forEach(log => {
                const date = getLogDate(log.timestamp);
                if (date.getFullYear() !== year || date.getMonth() !== month) return;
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

        async function cleanupOldLogs(uid) {
            const cutoff = new Date();
            cutoff.setDate(cutoff.getDate() - 90);
            cutoff.setHours(0, 0, 0, 0);
            const cols = ['sleep_logs','weight_logs','diet_breaks','workouts','workout_logs','meal_logs','snack_logs','workout_checks','extra_cal_logs'];
            for (const col of cols) {
                const snap = await getDocs(query(collection(db, col), where('userId', '==', uid)));
                for (const d of snap.docs) {
                    const data = d.data();
                    let docDate;
                    if (data.timestamp?.toDate) {
                        docDate = data.timestamp.toDate();
                    } else if (data.date) {
                        const [y, m, day] = data.date.split('-').map(Number);
                        docDate = new Date(y, m - 1, day);
                    } else continue;
                    if (docDate < cutoff) await deleteDoc(doc(db, col, d.id));
                }
            }
        }

        function setupRealtimeLogs() {
            unsubscribers.forEach(fn => fn());
            unsubscribers = [];

            cleanupOldLogs(currentUser.uid);

            let dietLogs = [], workoutLogs = [], legacyLogs = [], sleepLogs = [], weightLogs = [], workoutCheckLogs = [], mealLogs = [], snackLogs = [], extraCalLogs = [];
            const refresh = () => {
                currentLogs = [...dietLogs, ...workoutLogs, ...legacyLogs, ...sleepLogs, ...weightLogs, ...workoutCheckLogs]
                    .sort((a, b) => getMillis(b.timestamp) - getMillis(a.timestamp));
                currentMealLogs = mealLogs;
                currentSnackLogs = snackLogs;
                currentExtraCals = extraCalLogs;
                for (const [fn, arg] of [[renderCalendar, currentLogs], [updateMonthlySummary, currentLogs], [renderWeightChart, currentLogs], [renderWeeklySummary, undefined], [renderTodayTab, undefined]]) {
                    try { arg !== undefined ? fn(arg) : fn(); } catch(e) { console.error(fn.name + ':', e); }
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
                    else text = `<span class="text-primary font-medium">Workout:</span> ${(log.exercises || []).map(e => e.weight ? `${escapeHtml(e.name)} (${e.weight}lbs x ${e.reps})` : `${escapeHtml(e.name)} (${e.value}${e.unit})`).join(', ')}`;
                    return `<li class="p-3 bg-slate-50 rounded-lg border border-slate-100 flex flex-col sm:flex-row sm:justify-between sm:items-center gap-1"><div class="flex-1 text-xs sm:text-sm">${text}</div><div class="text-[10px] text-slate-400 whitespace-nowrap">${date}</div></li>`;
                }).join('');
            };

            const uid = currentUser.uid;
            const q = col => query(collection(db, col), where('userId', '==', uid));
            unsubscribers.push(onSnapshot(q('diet_breaks'),    s => { dietLogs         = s.docs.map(d => ({id: d.id, type: 'diet',            ...d.data()})); refresh(); }));
            unsubscribers.push(onSnapshot(q('workouts'),       s => { workoutLogs      = s.docs.map(d => ({id: d.id, type: 'workout_session', ...d.data()})); refresh(); }));
            unsubscribers.push(onSnapshot(q('workout_logs'),   s => { legacyLogs       = s.docs.map(d => ({id: d.id, type: d.data().type ?? 'workout_session', ...d.data()})); refresh(); }));
            unsubscribers.push(onSnapshot(q('sleep_logs'),     s => { sleepLogs        = s.docs.map(d => ({id: d.id, type: 'sleep',         ...d.data()})); refresh(); }));
            unsubscribers.push(onSnapshot(q('weight_logs'),    s => { weightLogs       = s.docs.map(d => ({id: d.id, type: 'weight',        ...d.data()})); refresh(); }));
            unsubscribers.push(onSnapshot(q('workout_checks'), s => { workoutCheckLogs = s.docs.map(d => ({id: d.id, type: d.data().type ?? 'workout_check', ...d.data()})); refresh(); }));
            const normDoc = d => { const r = {id: d.id, ...d.data()}; if (r.date) r.date = padDate(r.date); return r; };
            unsubscribers.push(onSnapshot(q('meal_logs'),      s => { mealLogs         = s.docs.map(normDoc); refresh(); }));
            unsubscribers.push(onSnapshot(q('snack_logs'),     s => { snackLogs        = s.docs.map(d => ({...normDoc(d), type: 'snack'})); refresh(); }));
            unsubscribers.push(onSnapshot(q('extra_cal_logs'), s => { extraCalLogs     = s.docs.map(d => ({...normDoc(d), type: 'extra_cal'})); refresh(); }));
        }

        const WRITE_SCHEMA = {
            meal_logs:      { meal: 'string', date: 'string', followed: 'boolean', userId: 'string', cal: 'number', protein: 'number' },
            sleep_logs:     { hours: 'number', date: 'string', userId: 'string' },
            weight_logs:    { weight: 'number', date: 'string', userId: 'string' },
            snack_logs:     { slot: 'number', food: 'string', date: 'string', userId: 'string' },
            extra_cal_logs: { calories: 'number', date: 'string', userId: 'string' },
        };
        function validateWrite(colName, data) {
            const schema = WRITE_SCHEMA[colName];
            if (!schema) return;
            for (const [field, type] of Object.entries(schema)) {
                if (data[field] == null) throw new Error(`${colName}: missing '${field}'`);
                if (typeof data[field] !== type) throw new Error(`${colName}: '${field}' must be ${type}`);
                if (type === 'number' && !isFinite(data[field])) throw new Error(`${colName}: '${field}' is not finite`);
            }
        }

        window.saveMealLog = async (mealName, followed, notes = '', cal = null, protein = null) => {
            if (!currentUser) return;
            const dateStr = todayStr();
            const docId   = `${currentUser.uid}_${dateStr}_${mealName.replace(/\s+/g,'_')}`;
            const resolvedCal     = cal     ?? (followed ? (MEAL_CALS[mealName]     ?? 0) : 0);
            const resolvedProtein = protein ?? (followed ? (MEAL_PROTEINS[mealName] ?? 0) : 0);
            const data    = { meal: mealName, date: dateStr, followed, notes, userId: currentUser.uid, timestamp: serverTimestamp(), cal: resolvedCal, protein: resolvedProtein };
            const ref = doc(db, 'meal_logs', docId);
            await dbOp(async () => {
                validateWrite('meal_logs', data);
                await setDoc(ref, data);
                const label = followed ? `${mealName} ✓` : `${mealName} logged`;
                showToast(label, () => deleteDoc(ref));
            });
        };

        window.startOffPlanEntry = (mealName) => { offPlanPendingMeal = mealName; renderTodayTab(); };

        window.saveOffPlanMeal = async (mealName) => {
            const notes   = document.getElementById('offPlanInput')?.value.trim() ?? '';
            const cal     = parseInt(document.getElementById('offPlanCal')?.value) || 1500;
            const protein = parseInt(document.getElementById('offPlanProtein')?.value) || 0;
            offPlanPendingMeal = null;
            await saveMealLog(mealName, false, notes, cal, protein || null);
        };

        window.skipOffPlanNote = async (mealName) => {
            offPlanPendingMeal = null;
            await saveMealLog(mealName, false, '', MEAL_CALS[mealName] ?? 0, 0);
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

        window.saveEveningDrink = async (choice) => {
            if (!currentUser) return;
            const dateStr = todayStr();
            const docId   = `${currentUser.uid}_${dateStr}_After-dinner_shake`;
            const labels  = { shake: 'Protein Shake logged!', latte: 'Vanilla Latte logged!', skip: 'Daily drink skipped.' };
            const ref = doc(db, 'meal_logs', docId);
            await dbOp(async () => {
                const drinkData = { meal: 'After-dinner shake', choice, date: dateStr, followed: choice === 'shake', notes: '', cal: DRINK_CALS[choice] ?? 0, protein: DRINK_PROTEINS[choice] ?? 0, userId: currentUser.uid, timestamp: serverTimestamp() };
                validateWrite('meal_logs', drinkData);
                await setDoc(ref, drinkData);
                showToast(labels[choice] || 'Logged!', () => deleteDoc(ref));
            });
        };

        window.saveSnackLog = async (slot, food) => {
            if (!currentUser) return;
            const dateStr = todayStr();
            const docId   = `${currentUser.uid}_${dateStr}_snack${slot}`;
            const ref = doc(db, 'snack_logs', docId);
            await dbOp(async () => {
                const snackCal = SNACK_OPTIONS.find(s => s.name === food)?.cal ?? 0;
                const snackData = { slot, food, cal: snackCal, date: dateStr, userId: currentUser.uid, timestamp: serverTimestamp() };
                validateWrite('snack_logs', snackData);
                await setDoc(ref, snackData);
                showToast(`Snack ${slot}: ${food}`, () => deleteDoc(ref));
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
            const daysData = {};
            for (let i = 1; i <= daysInMonth; i++) daysData[i] = { calsIn: 0, proteinIn: 0, hasLog: false, dietBreak: false };

            // Diet breaks
            logs.forEach(log => {
                if (log.type !== 'diet') return;
                const d = getLogDate(log.timestamp);
                if (d.getFullYear() !== year || d.getMonth() !== month) return;
                daysData[d.getDate()].dietBreak = true;
            });

            // Meal calories + protein
            currentMealLogs.forEach(ml => {
                if (!ml.date) return;
                const [y, m2, d2] = ml.date.split('-').map(Number);
                if (y !== year || m2 - 1 !== month) return;
                const choice = ml.meal === 'After-dinner shake' ? (ml.choice ?? (ml.followed ? 'shake' : 'skip')) : null;
                const cal  = ml.cal     ?? (choice !== null ? (DRINK_CALS[choice]     ?? 0) : (ml.followed ? (MEAL_CALS[ml.meal]     ?? 0) : 0));
                const prot = ml.protein ?? (choice !== null ? (DRINK_PROTEINS[choice] ?? 0) : (ml.followed ? (MEAL_PROTEINS[ml.meal] ?? 0) : 0));
                daysData[d2].calsIn    += cal;
                daysData[d2].proteinIn += prot;
                daysData[d2].hasLog = true;
            });

            // Snack calories + protein
            currentSnackLogs.forEach(sl => {
                if (!sl.date) return;
                const [y, m2, d2] = sl.date.split('-').map(Number);
                if (y !== year || m2 - 1 !== month) return;
                daysData[d2].calsIn    += SNACK_CAL_ALL[sl.food]      ?? 0;
                daysData[d2].proteinIn += SNACK_PROTEIN_ALL[sl.food]  ?? 0;
                daysData[d2].hasLog = true;
            });

            // Extra (unplanned) calories
            currentExtraCals.forEach(e => {
                if (!e.date) return;
                const [y, m2, d2] = e.date.split('-').map(Number);
                if (y !== year || m2 - 1 !== month) return;
                daysData[d2].calsIn += e.calories || 0;
                daysData[d2].hasLog = true;
            });


            const cells = [];
            for (let i = 0; i < new Date(year, month, 1).getDay(); i++) cells.push('<div></div>');
            for (let i = 1; i <= daysInMonth; i++) {
                const d        = daysData[i];
                const isToday  = i === now.getDate() && month === now.getMonth() && year === now.getFullYear();
                const isFuture = new Date(year, month, i) > now;

                let colorCls  = 'bg-slate-100 border-slate-200 text-slate-400';
                let scoreHtml = '';

                if (!isFuture && d.hasLog) {
                    const calDateStr = `${year}-${String(month+1).padStart(2,'0')}-${String(i).padStart(2,'0')}`;
                    const tdee = getActualTDEE(calDateStr);
                    const net  = d.calsIn - tdee;
                    const label = (net > 0 ? '+' : '') + net;
                    if      (net <= -400) colorCls = 'bg-emerald-100 border-emerald-300 text-emerald-800';
                    else if (net <= -200) colorCls = 'bg-lime-100    border-lime-300    text-lime-800';
                    else if (net <=    0) colorCls = 'bg-amber-100   border-amber-300   text-amber-800';
                    else                  colorCls = 'bg-rose-100    border-rose-300    text-rose-800';
                    const indicator = d.proteinIn >= 160
                        ? '<span class="absolute top-0.5 left-0.5 w-2 h-2 rounded-full bg-emerald-500"></span>'
                        : '<span class="absolute top-0.5 left-0.5 text-[8px] leading-none font-black text-rose-500">✗</span>';
                    scoreHtml = `${indicator}<span class="absolute bottom-0.5 left-1/2 -translate-x-1/2 text-[6px] leading-none font-bold opacity-70">${label}</span>`;
                }

                const ring     = isToday ? 'ring-2 ring-primary ring-offset-1' : '';
                const dietDot  = d.dietBreak ? '<span class="absolute top-0.5 right-0.5 w-1.5 h-1.5 rounded-full bg-negative"></span>' : '';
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
        window.closeDayModal = () => document.getElementById('dayModal').classList.add('hidden');

        let _dayEditState = null;
        window.editDayRow = (type, docId, year, month, day) => {
            if (type === 'meal') {
                const ml = currentMealLogs.find(l => l.id === docId);
                _dayEditState = { type, docId, year, month, day, data: ml ? { cal: ml.cal, protein: ml.protein, notes: ml.notes, meal: ml.meal, followed: ml.followed } : {} };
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
                const notesVal = document.getElementById('deNotesEdit')?.value.trim() ?? '';
                const cal = calVal !== '' && calVal != null ? parseInt(calVal) : undefined;
                const protein = proVal !== '' && proVal != null ? parseInt(proVal) : undefined;
                const existing = currentMealLogs.find(l => l.id === docId);
                if (existing) {
                    const update = { ...existing };
                    if (cal != null && !isNaN(cal)) update.cal = cal;
                    if (protein != null && !isNaN(protein)) update.protein = protein;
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
            const dateStr = `${year}-${String(month + 1).padStart(2,'0')}-${String(day).padStart(2,'0')}`;
            const dow     = new Date(year, month, day).getDay();
            const dowName = ['Sun','Mon','Tue','Wed','Thu','Fri','Sat'][dow];
            const monName = ['Jan','Feb','Mar','Apr','May','Jun','Jul','Aug','Sep','Oct','Nov','Dec'][month];
            document.getElementById('dayModalTitle').textContent = `${dowName}, ${monName} ${day}`;

            const tdee = getActualTDEE(`${year}-${String(month+1).padStart(2,'0')}-${String(day).padStart(2,'0')}`);

            const rows = [];
            const dayStart = new Date(year, month, day).getTime();
            const dayEnd   = dayStart + 86400000;

            const inDay = log => {
                if (log.date) { const [y,m,d2] = log.date.split('-').map(Number); return y===year && m-1===month && d2===day; }
                const ms = getMillis(log.timestamp);
                return ms >= dayStart && ms < dayEnd;
            };

            const addRow = (label, value, success, editFn) => {
                const bg   = success === true  ? 'bg-emerald-50 border-emerald-100' :
                             success === false ? 'bg-orange-50 border-orange-100'  : 'bg-slate-50 border-slate-100';
                const icon = success === true  ? '<span class="text-emerald-500 font-bold">✓</span>' :
                             success === false ? '<span class="text-orange-500 font-bold">✗</span>' : '<span class="text-slate-400">—</span>';
                const editBtn = editFn ? `<button onclick="${editFn}" class="text-[11px] text-slate-400 hover:text-indigo-600 shrink-0 px-1 ml-1 transition-colors">Edit</button>` : '';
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
                if (m.name === 'After-dinner shake') {
                    const choice = ml.choice ?? (ml.followed ? 'shake' : 'skip');
                    const drinkCal = DRINK_CALS[choice] ?? 0;
                    const drinkLabel = choice === 'shake' ? 'Protein Shake' : choice === 'latte' ? 'Vanilla Latte' : 'Skipped';
                    const drinkVal = drinkCal > 0 ? `${drinkLabel} · ${drinkCal} cal` : drinkLabel;
                    addRow('Daily Drink', drinkVal, true);
                } else {
                    const mCal = ml.followed ? (MEAL_CALS[m.name] ?? 0) : (ml.cal ?? MEAL_CALS[m.name] ?? 0);
                    const mStatus = ml.followed ? 'On plan' : 'Off plan';
                    const mProStr = !ml.followed && ml.protein ? ` · ${ml.protein}g protein` : '';
                    const mEditFn = !ml.followed ? `editDayRow('meal','${ml.id}',${year},${month},${day})` : null;
                    addRow(m.name, `${mStatus} · ${mCal} cal${mProStr}`, ml.followed, mEditFn);
                }
            });

            // Snacks
            [1, 2].forEach(slot => {
                const sl = currentSnackLogs.find(l => l.date === dateStr && l.slot === slot);
                if (!sl) return;
                const sCal = sl.cal ?? SNACK_CAL_ALL[sl.food] ?? null;
                addRow(`Snack ${slot}`, sCal != null ? `${sl.food} · ${sCal} cal` : sl.food, true);
            });

            // Extra (unplanned) calories
            const extras = currentExtraCals.filter(e => e.date === dateStr);
            if (extras.length) {
                const total = extras.reduce((s, e) => s + (e.calories || 0), 0);
                extras.forEach(e => addRow('Unplanned', `${e.note ? escapeHtml(e.note) + ' · ' : ''}${e.calories} cal`, false));
                if (extras.length > 1) addRow('Unplanned total', `+${total} cal`, false);
            }

            // Workout
            const wLog = currentLogs.find(l => l.type === 'workout_session' && l.date === dateStr);
            if (wLog) {
                const wtLabels = { lift_walk: 'Lift + Walk', walk: 'Walk', rest: 'Rest' };
                addRow('Workout', wtLabels[wLog.workoutType] ?? wLog.workoutType, true);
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
            }

            // ── Calorie + protein summary ──
            const { calsIn, proteinIn } = calcDayTotals(dateStr);

            if (calsIn > 0 || proteinIn > 0) {
                const proteinTarget = 160;
                const proMet    = proteinIn >= proteinTarget;
                const proColor  = proMet ? 'text-emerald-600' : 'text-amber-500';
                const proBar    = proMet ? 'bg-emerald-400' : 'bg-amber-400';
                const proPct    = Math.min(100, Math.round(proteinIn / proteinTarget * 100));
                const proLabel  = proMet ? 'Goal met!' : `${proteinTarget - proteinIn}g to go`;
                let calBlock = '';
                if (calsIn > 0) {
                    const net      = calsIn - tdee;
                    const netLabel = (net > 0 ? '+' : '') + net;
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
                        <div>
                            <div class="flex justify-between items-baseline mb-1">
                                <span class="text-xs font-bold text-slate-500 uppercase tracking-wide">Protein</span>
                                <span class="text-xs font-bold ${proColor}">${proLabel}</span>
                            </div>
                            <div class="flex justify-between text-xs text-slate-500 mb-1.5">
                                <span>Consumed <span class="font-semibold text-slate-700">${proteinIn}g</span></span>
                                <span>Target <span class="font-semibold text-slate-700">${proteinTarget}g</span></span>
                            </div>
                            <div class="w-full bg-slate-200 rounded-full h-2">
                                <div class="${proBar} h-2 rounded-full transition-all" style="width:${proPct}%"></div>
                            </div>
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

        async function backfillAllFields(uid) {
            const flagKey = `awt_backfill_v2_${uid}`;
            try { if (localStorage.getItem(flagKey)) return; } catch {}
            const tsToDate = ts => { try { return ts?.toDate?.() ?? new Date(ts); } catch { return null; } };
            const fmtDate  = d  => `${d.getFullYear()}-${String(d.getMonth()+1).padStart(2,'0')}-${String(d.getDate()).padStart(2,'0')}`;
            for (const col of ['sleep_logs', 'weight_logs']) {
                const snap = await getDocs(query(collection(db, col), where('userId', '==', uid)));
                for (const d of snap.docs) {
                    const data = d.data();
                    if (!data.date && data.timestamp) {
                        const ts = tsToDate(data.timestamp);
                        if (ts) await updateDoc(d.ref, { date: fmtDate(ts) });
                    }
                }
            }
            const mealSnap = await getDocs(query(collection(db, 'meal_logs'), where('userId', '==', uid)));
            for (const d of mealSnap.docs) {
                const data = d.data();
                const updates = {};
                if (data.cal == null) {
                    if (data.meal === 'After-dinner shake') {
                        const choice = data.choice ?? (data.followed ? 'shake' : 'skip');
                        updates.cal = { shake: 300, latte: 107, skip: 0 }[choice] ?? 0;
                    } else {
                        updates.cal = data.followed ? ({ Breakfast: 680, Lunch: 925, Dinner: 525 }[data.meal] ?? 0) : (data.cal ?? 0);
                    }
                }
                if (data.protein == null) {
                    if (data.meal === 'After-dinner shake') {
                        const choice = data.choice ?? (data.followed ? 'shake' : 'skip');
                        updates.protein = { shake: 36, latte: 8, skip: 0 }[choice] ?? 0;
                    } else {
                        updates.protein = data.followed ? ({ Breakfast: 45, Lunch: 95, Dinner: 42 }[data.meal] ?? 0) : 0;
                    }
                }
                if (!data.date && data.timestamp) {
                    const ts = tsToDate(data.timestamp);
                    if (ts) updates.date = fmtDate(ts);
                }
                if (Object.keys(updates).length) await updateDoc(d.ref, updates);
            }
            const snackSnap = await getDocs(query(collection(db, 'snack_logs'), where('userId', '==', uid)));
            const SNACK_P = { Carrots: 1, 'Cheese Stick': 7, 'Greek Yogurt': 11, '10 Almonds': 3, '1 Oreo': 0 };
            for (const d of snackSnap.docs) {
                const data = d.data();
                if (data.protein == null) await updateDoc(d.ref, { protein: SNACK_P[data.food] ?? 0 });
            }
            try { localStorage.setItem(flagKey, '1'); } catch {}
        }

        function updateOnlineStatus() {
            document.getElementById('offline-banner')?.classList.toggle('hidden', navigator.onLine);
        }
        window.addEventListener('online',  updateOnlineStatus);
        window.addEventListener('offline', updateOnlineStatus);
        updateOnlineStatus();

        const OWNER_ID = 'aldo_awt_owner';
        onAuthStateChanged(auth, u => {
            if (u) { currentUser = { ...u, uid: OWNER_ID }; backfillAllFields(OWNER_ID); setupRealtimeLogs(); }
        });
        signInAnonymously(auth);
    