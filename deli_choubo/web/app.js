const state = {
  deliveries: [],
  income: [],
  expenses: [],
  settings: {},
  today: new Date().toISOString().slice(0, 10),
  page: "dashboard",
  editing: { deliveries: null, income: null, expenses: null },
};

const pageNames = {
  dashboard: "概要",
  deliveries: "配達記録",
  income: "入金記録",
  expenses: "経費記録",
  ledger: "帳簿・申告",
  settings: "設定",
};

const money = (value) => `${Math.round(Number(value) || 0).toLocaleString("ja-JP")}円`;
const oneDecimal = (value) => `${(Number(value) || 0).toLocaleString("ja-JP", { maximumFractionDigits: 1 })}`;
const twoDecimals = (value) => (Number(value) || 0).toLocaleString("ja-JP", { maximumFractionDigits: 2 });
const el = (id) => document.getElementById(id);
let toastTimer;

function formatDateDisplay(value) {
  return value ? value.replaceAll("-", "/") : "";
}

function parseDateInput(value) {
  const text = String(value || "").trim();
  const match = text.match(/^(\d{4})[./-](\d{1,2})[./-](\d{1,2})$/)
    || text.match(/^(\d{4})年(\d{1,2})月(\d{1,2})日?$/);
  if (!match) throw new Error("日付は YYYY/MM/DD 形式で入力してください");
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const parsed = new Date(year, month - 1, day);
  if (year < 1000 || year > 9999 || parsed.getFullYear() !== year
      || parsed.getMonth() !== month - 1 || parsed.getDate() !== day) {
    throw new Error("有効な年月日を入力してください");
  }
  return `${yearText}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

async function api(url, options = {}) {
  const response = await fetch(url, {
    ...options,
    headers: { "Content-Type": "application/json", ...(options.headers || {}) },
  });
  let payload;
  try {
    payload = await response.json();
  } catch {
    throw new Error("サーバーからの応答を読み取れませんでした");
  }
  if (!response.ok) throw new Error(payload.error || `通信に失敗しました (${response.status})`);
  return payload;
}

function toast(message, error = false) {
  const node = el("toast");
  node.textContent = message;
  node.classList.toggle("error", error);
  node.classList.add("show");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => node.classList.remove("show"), 3200);
}

async function loadData() {
  try {
    const data = await api("/api/bootstrap");
    state.deliveries = data.deliveries;
    state.income = data.income;
    state.expenses = data.expenses;
    state.settings = data.settings;
    state.today = data.today;
    document.querySelectorAll(".record-form").forEach((form) => {
      const dateField = form.elements.namedItem("date");
      if (!dateField.value) dateField.value = formatDateDisplay(state.today);
      const startField = form.elements.namedItem("start_time");
      if (startField && !startField.value) {
        startField.value = new Date().toTimeString().slice(0, 5);
      }
    });
    el("today-label").textContent = new Date(`${state.today}T12:00:00`).toLocaleDateString("ja-JP", {
      year: "numeric", month: "long", day: "numeric", weekday: "short",
    });
    populateFilters();
    fillSettingsForm();
    renderAll();
  } catch (error) {
    toast(error.message, true);
  }
}

function navigate(page) {
  if (!pageNames[page]) return;
  state.page = page;
  document.querySelectorAll(".page").forEach((section) => section.classList.toggle("active", section.id === `page-${page}`));
  document.querySelectorAll("[data-nav]").forEach((button) => button.classList.toggle("active", button.dataset.nav === page));
  el("page-breadcrumb").textContent = pageNames[page];
  window.scrollTo({ top: 0, behavior: "smooth" });
}

function populateSelect(select, values, allLabel) {
  const old = select.value;
  select.replaceChildren();
  if (allLabel !== null) {
    const option = document.createElement("option");
    option.value = "";
    option.textContent = allLabel;
    select.append(option);
  }
  values.forEach((value) => {
    const option = document.createElement("option");
    option.value = value;
    option.textContent = value;
    select.append(option);
  });
  select.value = values.includes(old) ? old : (allLabel === null ? values[0] : "");
}

function populateFilters() {
  const years = new Set([state.today.slice(0, 4)]);
  [...state.deliveries, ...state.income, ...state.expenses].forEach((row) => {
    if (row.date) years.add(row.date.slice(0, 4));
  });
  const sortedYears = [...years].sort((a, b) => b.localeCompare(a));
  const dashboardYear = el("filter-year").value;
  const ledgerYear = el("ledger-year").value;
  populateSelect(el("filter-year"), sortedYears, null);
  populateSelect(el("ledger-year"), sortedYears, null);
  if (sortedYears.includes(dashboardYear)) el("filter-year").value = dashboardYear;
  if (sortedYears.includes(ledgerYear)) el("ledger-year").value = ledgerYear;
  const months = Array.from({ length: 12 }, (_, i) => String(i + 1).padStart(2, "0"));
  const dashboardMonth = el("filter-month").value;
  const ledgerMonth = el("ledger-month").value;
  populateSelect(el("filter-month"), months, "すべての月");
  populateSelect(el("ledger-month"), months, "すべての月");
  [el("filter-month"), el("ledger-month")].forEach((select) => {
    [...select.options].forEach((option) => {
      if (option.value) option.textContent = `${option.value}月`;
    });
  });
  if (months.includes(dashboardMonth)) el("filter-month").value = dashboardMonth;
  if (months.includes(ledgerMonth)) el("ledger-month").value = ledgerMonth;
}

function dateMatches(value, year, month) {
  return (!year || value.startsWith(year)) && (!month || value.startsWith(`${year}-${month}`));
}

function filterDeliveries({ year = "", month = "", platform = "" } = {}) {
  return state.deliveries.filter((row) =>
    dateMatches(row.date, year, month) && (!platform || row.platform === platform));
}

function filterIncome({ year = "", month = "", platform = "" } = {}) {
  return state.income.filter((row) =>
    dateMatches(row.date, year, month) && (!platform || row.platform === platform));
}

function businessRatio() {
  const start = Number(state.settings.odo_start) || 0;
  const end = Number(state.settings.odo_end) || 0;
  const distance = state.deliveries.reduce((sum, row) => sum + (Number(row.distance) || 0), 0);
  const factor = Number(state.settings.distance_factor) > 0 ? Number(state.settings.distance_factor) : 1;
  const total = end - start;
  return { ratio: total > 0 ? Math.min((distance * factor) / total, 1) : 1, distance, factor, total };
}

function parkingEntries(year, month) {
  const monthly = Number(state.settings.parking_monthly) || 0;
  if (monthly <= 0) return [];
  const months = new Map();
  state.deliveries.forEach((row) => {
    if (!dateMatches(row.date, year, month)) return;
    const ym = row.date.slice(0, 7);
    if (!months.has(ym)) months.set(ym, new Set());
    months.get(ym).add(row.date);
  });
  return [...months.entries()].map(([ym, days]) => {
    const [y, m] = ym.split("-").map(Number);
    const calendarDays = new Date(y, m, 0).getDate();
    const amount = Math.round(monthly * days.size / calendarDays);
    return {
      date: `${ym}-${String(calendarDays).padStart(2, "0")}`,
      subject: "経費（駐輪場按分）",
      description: `駐輪場代 配達${days.size}日/${calendarDays}日`,
      vendor: "",
      amount,
      note: `月額${money(monthly)} × ${days.size}/${calendarDays}`,
    };
  });
}

function ledgerRows(year = "", month = "") {
  const rows = [];
  state.income.filter((row) => dateMatches(row.date, year, month)).forEach((row) => {
    rows.push({
      date: row.date, subject: "売上高", description: `${row.platform} 振込`,
      vendor: row.platform, amount: Number(row.amount) || 0, note: row.note || "",
      kind: "income",
    });
  });
  const { ratio } = businessRatio();
  state.expenses.filter((row) => dateMatches(row.date, year, month)).forEach((row) => {
    const allocated = row.category === "100%事業用" ? Number(row.amount) || 0 : Math.round((Number(row.amount) || 0) * ratio);
    rows.push({
      date: row.date, subject: row.category === "100%事業用" ? "経費（事業）" : "経費（按分）",
      description: `${row.subject || "雑費"}${row.description ? ` / ${row.description}` : ""}`,
      vendor: row.vendor || "", amount: allocated,
      note: row.category === "100%事業用" ? row.category : `按分${(ratio * 100).toFixed(1)}% / 元額${money(row.amount)}`,
      kind: "expense",
    });
  });
  parkingEntries(year, month).forEach((row) => rows.push({ ...row, kind: "expense" }));
  return rows.sort((a, b) => a.date.localeCompare(b.date));
}

function currentDashboardFilter() {
  return {
    year: el("filter-year").value,
    month: el("filter-month").value,
    platform: el("filter-platform").value,
  };
}

function renderDashboard() {
  const filter = currentDashboardFilter();
  const deliveries = filterDeliveries(filter);
  const income = filterIncome(filter);
  const ledger = ledgerRows(filter.year, filter.month);
  const totalIncome = income.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const totalExpenses = ledger.filter((row) => row.kind === "expense").reduce((sum, row) => sum + row.amount, 0);
  const amount = deliveries.reduce((sum, row) => sum + Number(row.amount || 0), 0);
  const minutes = deliveries.reduce((sum, row) => sum + Number(row.duration || 0), 0);
  const distance = deliveries.reduce((sum, row) => sum + Number(row.distance || 0), 0);
  const hours = minutes / 60;
  const days = new Set(deliveries.map((row) => row.date)).size;
  const count = deliveries.reduce((sum, row) => sum + Number(row.count || 1), 0);
  el("metric-income").textContent = money(totalIncome);
  el("metric-hours").textContent = `${twoDecimals(hours)}時間`;
  el("metric-days").textContent = `稼働日 ${days.toLocaleString("ja-JP")}日`;
  el("metric-distance").textContent = `${oneDecimal(distance)} km`;
  el("metric-jobs").textContent = `配達 ${count.toLocaleString("ja-JP")} 件`;
  el("metric-hourly").textContent = money(hours ? amount / hours : 0);
  el("metric-per-km").textContent = `${distance ? (amount / distance).toFixed(1) : "0.0"}円 / km`;
  el("metric-per-job").textContent = `${money(count ? amount / count : 0)} / 件`;
  el("metric-jobs-hour").textContent = `${hours ? (count / hours).toFixed(2) : "0.00"}件 / 時間`;
  el("summary-income").textContent = money(totalIncome);
  el("summary-expenses").textContent = money(totalExpenses);
  const net = totalIncome - totalExpenses;
  el("summary-net").textContent = money(net);
  el("summary-net").style.color = net < 0 ? "#b55e58" : "";
  renderChart(deliveries);
  renderRecent(deliveries);
}

function renderChart(deliveries) {
  const grouped = new Map();
  deliveries.forEach((row) => grouped.set(row.date, (grouped.get(row.date) || 0) + Number(row.amount || 0)));
  const values = [...grouped.entries()].sort(([a], [b]) => a.localeCompare(b)).slice(-12);
  const chart = el("delivery-chart");
  chart.replaceChildren();
  const max = Math.max(...values.map(([, value]) => value), 1);
  values.forEach(([day, value]) => {
    const bar = document.createElement("div");
    bar.className = "chart-bar";
    bar.style.height = `${Math.max(4, value / max * 100)}%`;
    bar.title = `${day} · ${money(value)}`;
    chart.append(bar);
  });
  const axis = el("chart-axis");
  axis.replaceChildren();
  [values[0]?.[0], values[Math.floor((values.length - 1) / 2)]?.[0], values.at(-1)?.[0]]
    .filter((value, index, list) => value && list.indexOf(value) === index)
    .forEach((value) => {
      const label = document.createElement("span");
      label.textContent = value.slice(5).replace("-", "/");
      axis.append(label);
    });
  if (!values.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    empty.textContent = "この期間の配達記録はありません";
    chart.append(empty);
  }
}

function makeCell(row, value, className = "") {
  const cell = document.createElement("td");
  if (className) cell.className = className;
  cell.textContent = value ?? "";
  row.append(cell);
  return cell;
}

function fillTable(body, rows, columns, emptyMessage = "記録はまだありません") {
  body.replaceChildren();
  if (!rows.length) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.className = "empty-state";
    td.colSpan = columns;
    td.textContent = emptyMessage;
    tr.append(td);
    body.append(tr);
  }
}

function platformTag(value) {
  const tag = document.createElement("span");
  tag.className = `platform-tag${value === "出前館" ? " platform-demae" : ""}`;
  tag.textContent = value || "—";
  return tag;
}

function renderRecent(deliveries) {
  const body = el("recent-deliveries");
  body.replaceChildren();
  const rows = [...deliveries].sort((a, b) =>
    `${b.date} ${b.start_time}`.localeCompare(`${a.date} ${a.start_time}`)).slice(0, 6);
  if (!rows.length) return fillTable(body, rows, 6, "配達記録を登録すると、ここに表示されます");
  rows.forEach((item) => {
    const tr = document.createElement("tr");
    makeCell(tr, item.date);
    const pf = document.createElement("td"); pf.append(platformTag(item.platform)); tr.append(pf);
    const type = document.createElement("td");
    const typeTag = document.createElement("span"); typeTag.className = "type-tag"; typeTag.textContent = item.type || "配達売上"; type.append(typeTag); tr.append(type);
    makeCell(tr, item.duration ? `${item.duration}分` : "—");
    makeCell(tr, `${oneDecimal(item.distance)} km`);
    makeCell(tr, money(item.amount), "align-right amount-cell");
    body.append(tr);
  });
}

function renderRecordTable(table, bodyId, countId, totalId) {
  const rows = [...state[table]].sort((a, b) => b.date.localeCompare(a.date) || b.id - a.id);
  const body = el(bodyId);
  body.replaceChildren();
  el(countId).textContent = `${rows.length.toLocaleString("ja-JP")} 件`;
  if (totalId) el(totalId).textContent = money(rows.reduce((sum, row) => sum + Number(row.amount || 0), 0));
  if (!rows.length) return fillTable(body, rows, table === "deliveries" ? 8 : 5, "まだ記録がありません。上のフォームから登録できます。");
  rows.forEach((item) => {
    const tr = document.createElement("tr");
    tr.dataset.id = item.id;
    if (table === "deliveries") {
      makeCell(tr, item.date);
      makeCell(tr, item.start_time || "—");
      const pf = document.createElement("td"); pf.append(platformTag(item.platform)); tr.append(pf);
      const type = document.createElement("td");
      const badge = document.createElement("span"); badge.className = "type-tag"; badge.textContent = item.type; type.append(badge); tr.append(type);
      makeCell(tr, `${Number(item.duration) || 0}分`);
      makeCell(tr, `${oneDecimal(item.distance)} km`);
      makeCell(tr, money(item.amount), "align-right amount-cell");
      appendActions(tr, table, item.id);
    } else if (table === "income") {
      makeCell(tr, item.date);
      const pf = document.createElement("td"); pf.append(platformTag(item.platform)); tr.append(pf);
      makeCell(tr, item.note || "—");
      makeCell(tr, money(item.amount), "align-right amount-cell");
      appendActions(tr, table, item.id);
    } else {
      makeCell(tr, item.date);
      const description = document.createElement("td");
      const strong = document.createElement("strong"); strong.textContent = item.subject || "雑費";
      const detail = document.createElement("span"); detail.style.marginLeft = "7px"; detail.textContent = item.description || "";
      description.append(strong, detail); tr.append(description);
      makeCell(tr, item.vendor || "—");
      const category = document.createElement("td");
      const badge = document.createElement("span"); badge.className = "category-tag"; badge.textContent = item.category; category.append(badge); tr.append(category);
      makeCell(tr, money(item.amount), "align-right amount-cell");
      appendActions(tr, table, item.id);
    }
    body.append(tr);
  });
}

function appendActions(row, table, id) {
  const cell = document.createElement("td");
  const actions = document.createElement("div"); actions.className = "table-actions";
  [["編集", "edit"], ["削除", "delete"]].forEach(([label, action]) => {
    const button = document.createElement("button");
    button.type = "button";
    button.className = `table-action${action === "delete" ? " delete" : ""}`;
    button.dataset.action = action;
    button.dataset.table = table;
    button.dataset.id = id;
    button.textContent = label;
    actions.append(button);
  });
  cell.append(actions);
  row.append(cell);
}

function renderLedger() {
  const year = el("ledger-year").value;
  const month = el("ledger-month").value;
  const rows = ledgerRows(year, month);
  const income = rows.filter((row) => row.kind === "income").reduce((sum, row) => sum + row.amount, 0);
  const expenses = rows.filter((row) => row.kind === "expense").reduce((sum, row) => sum + row.amount, 0);
  el("ledger-income").textContent = money(income);
  el("ledger-expenses").textContent = money(expenses);
  el("ledger-net").textContent = money(income - expenses);
  const body = el("ledger-table");
  body.replaceChildren();
  if (!rows.length) return fillTable(body, rows, 6, "この期間の帳簿データはありません");
  rows.forEach((item) => {
    const tr = document.createElement("tr");
    makeCell(tr, item.date);
    makeCell(tr, item.subject);
    makeCell(tr, item.description);
    makeCell(tr, item.vendor || "—");
    makeCell(tr, money(item.amount), "align-right amount-cell");
    makeCell(tr, item.note);
    body.append(tr);
  });
}

function renderSettingsRatio() {
  const { ratio, distance, factor, total } = businessRatio();
  el("business-ratio").textContent = `${(ratio * 100).toFixed(1)}%`;
  el("ratio-detail").textContent = total > 0
    ? `${oneDecimal(distance)} km × ${factor} ÷ ${oneDecimal(total)} km`
    : "期末オドメーターを設定すると計算されます";
}

function fillSettingsForm() {
  const form = el("settings-form");
  Object.entries(state.settings).forEach(([key, value]) => {
    const field = form.elements.namedItem(key);
    if (field) field.value = value;
  });
}

function renderAll() {
  renderDashboard();
  renderRecordTable("deliveries", "deliveries-table", "deliveries-count");
  renderRecordTable("income", "income-table", "income-count", "income-total");
  renderRecordTable("expenses", "expenses-table", "expenses-count", "expenses-total");
  renderLedger();
  renderSettingsRatio();
}

function setupDatePicker(input) {
  const control = document.createElement("div");
  control.className = "date-control";
  input.parentNode.insertBefore(control, input);
  control.append(input);

  const trigger = document.createElement("button");
  trigger.className = "date-picker-trigger";
  trigger.type = "button";
  trigger.setAttribute("aria-label", "カレンダーを開く");
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.textContent = "▦";

  const popup = document.createElement("div");
  popup.className = "date-popover";
  popup.hidden = true;
  popup.setAttribute("role", "dialog");
  popup.setAttribute("aria-label", "日付を選択");
  control.append(trigger, popup);

  let visibleYear;
  let visibleMonth;
  const displayMonth = (year, month, focusNav = "") => {
    visibleYear = year;
    visibleMonth = month;
    drawCalendar();
    if (focusNav) popup.querySelector(`[data-month-nav="${focusNav}"]`)?.focus();
  };

  function drawCalendar() {
    popup.replaceChildren();
    const header = document.createElement("div");
    header.className = "date-calendar-header";
    const previous = document.createElement("button");
    previous.type = "button";
    previous.className = "date-month-nav";
    previous.dataset.monthNav = "previous";
    previous.setAttribute("aria-label", "前の月");
    previous.textContent = "‹";
    previous.addEventListener("click", () => {
      const month = new Date(visibleYear, visibleMonth - 1, 1);
      displayMonth(month.getFullYear(), month.getMonth(), "previous");
    });
    const title = document.createElement("strong");
    title.textContent = new Date(visibleYear, visibleMonth, 1)
      .toLocaleDateString("ja-JP", { year: "numeric", month: "long" });
    const next = document.createElement("button");
    next.type = "button";
    next.className = "date-month-nav";
    next.dataset.monthNav = "next";
    next.setAttribute("aria-label", "次の月");
    next.textContent = "›";
    next.addEventListener("click", () => {
      const month = new Date(visibleYear, visibleMonth + 1, 1);
      displayMonth(month.getFullYear(), month.getMonth(), "next");
    });
    header.append(previous, title, next);

    const weekdays = document.createElement("div");
    weekdays.className = "date-weekdays";
    ["日", "月", "火", "水", "木", "金", "土"].forEach((weekday) => {
      const label = document.createElement("span");
      label.textContent = weekday;
      weekdays.append(label);
    });

    const grid = document.createElement("div");
    grid.className = "date-days";
    const firstWeekday = new Date(visibleYear, visibleMonth, 1).getDay();
    const monthLength = new Date(visibleYear, visibleMonth + 1, 0).getDate();
    for (let blank = 0; blank < firstWeekday; blank += 1) {
      const spacer = document.createElement("span");
      spacer.className = "date-day-spacer";
      grid.append(spacer);
    }
    const selected = (() => {
      try { return parseDateInput(input.value); } catch { return ""; }
    })();
    for (let day = 1; day <= monthLength; day += 1) {
      const iso = `${visibleYear}-${String(visibleMonth + 1).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
      const button = document.createElement("button");
      button.type = "button";
      button.className = "date-day";
      button.textContent = String(day);
      button.setAttribute("aria-label", `${visibleYear}年${visibleMonth + 1}月${day}日`);
      if (iso === selected) button.classList.add("selected");
      if (iso === state.today) button.classList.add("today");
      button.addEventListener("click", () => {
        input.value = formatDateDisplay(iso);
        input.setCustomValidity("");
        input.dispatchEvent(new Event("input", { bubbles: true }));
        input.dispatchEvent(new Event("change", { bubbles: true }));
        popup.hidden = true;
        input.focus();
      });
      grid.append(button);
    }
    const footer = document.createElement("div");
    footer.className = "date-calendar-footer";
    const today = document.createElement("button");
    today.type = "button";
    today.textContent = "今日";
    today.addEventListener("click", () => {
      input.value = formatDateDisplay(state.today);
      input.setCustomValidity("");
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.dispatchEvent(new Event("change", { bubbles: true }));
      popup.hidden = true;
      input.focus();
    });
    footer.append(today);
    popup.append(header, weekdays, grid, footer);
  }

  trigger.addEventListener("click", () => {
    popup.hidden = !popup.hidden;
    if (!popup.hidden) {
      let selected;
      try {
        selected = parseDateInput(input.value);
      } catch {
        selected = state.today;
      }
      const [year, month] = selected.split("-").map(Number);
      displayMonth(year, month - 1);
    }
  });
  input.addEventListener("input", () => {
    if (!input.value.trim()) {
      input.setCustomValidity("");
      return;
    }
    try {
      parseDateInput(input.value);
      input.setCustomValidity("");
    } catch (error) {
      input.setCustomValidity(error.message);
    }
  });
  input.addEventListener("blur", () => {
    if (input.value.trim()) {
      try {
        input.value = formatDateDisplay(parseDateInput(input.value));
      } catch {
        return;
      }
    }
  });
  control.addEventListener("focusout", () => {
    requestAnimationFrame(() => {
      if (!control.contains(document.activeElement)) popup.hidden = true;
    });
  });
  input.addEventListener("keydown", (event) => {
    if (event.key === "Escape") popup.hidden = true;
  });
}

function resetForm(form, table, keep = {}) {
  form.reset();
  form.elements.namedItem("id").value = "";
  if (keep.date) form.elements.namedItem("date").value = keep.date;
  if (table === "deliveries") {
    if (keep.start_time !== undefined) form.elements.namedItem("start_time").value = keep.start_time;
    form.elements.namedItem("amount").value = "0";
    form.elements.namedItem("duration").value = "0";
    form.elements.namedItem("distance").value = "0";
  }
  state.editing[table] = null;
  const title = el(`${table}-form-title`);
  if (title) title.textContent = table === "deliveries" ? "配達を記録する" : table === "income" ? "入金を記録する" : "経費を記録する";
}

function recordFromForm(form) {
  const values = Object.fromEntries([...new FormData(form).entries()].filter(([key]) => key !== "id"));
  values.date = parseDateInput(values.date);
  return values;
}

function bindForms() {
  document.querySelectorAll(".record-form").forEach((form) => {
    const table = form.dataset.form;
    setupDatePicker(form.elements.namedItem("date"));
    form.addEventListener("submit", async (event) => {
      event.preventDefault();
      if (!form.reportValidity()) return;
      const id = form.elements.namedItem("id").value;
      const keep = {
        date: form.elements.namedItem("date").value,
        ...(table === "deliveries" ? { start_time: form.elements.namedItem("start_time").value } : {}),
      };
      try {
        await api(`/api/${table}${id ? `/${id}` : ""}`, {
          method: id ? "PUT" : "POST",
          body: JSON.stringify(recordFromForm(form)),
        });
        await loadData();
        resetForm(form, table, keep);
        toast(id ? "記録を更新しました" : "記録を追加しました");
        form.elements.namedItem(table === "expenses" ? "subject" : "amount").focus();
      } catch (error) {
        toast(error.message, true);
      }
    });
    form.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.target.tagName === "TEXTAREA") return;
      const controls = [...form.querySelectorAll("input:not([type=hidden]):not([type=submit]), select, textarea")]
        .filter((control) => !control.disabled);
      if (event.ctrlKey || controls.indexOf(event.target) === controls.length - 1) {
        event.preventDefault();
        form.requestSubmit();
        return;
      }
      if (controls.includes(event.target)) {
        event.preventDefault();
        controls[controls.indexOf(event.target) + 1]?.focus();
      }
    });
  });
}

function editRecord(table, id) {
  const row = state[table].find((item) => Number(item.id) === Number(id));
  if (!row) return toast("対象の記録が見つかりません", true);
  const form = document.querySelector(`[data-form="${table}"]`);
  Object.entries(row).forEach(([key, value]) => {
    const field = form.elements.namedItem(key);
    if (field) field.value = key === "date" ? formatDateDisplay(value) : value ?? "";
  });
  form.elements.namedItem("id").value = row.id;
  state.editing[table] = row.id;
  el(`${table}-form-title`).textContent = "記録を編集する";
  form.scrollIntoView({ behavior: "smooth", block: "center" });
  form.querySelector("input:not([type=hidden]), select")?.focus();
}

async function deleteRecord(table, id) {
  if (!confirm("この記録を削除しますか？この操作は取り消せません。")) return;
  try {
    await api(`/api/${table}/${id}`, { method: "DELETE" });
    await loadData();
    toast("記録を削除しました");
  } catch (error) {
    toast(error.message, true);
  }
}

function bindTableActions() {
  document.body.addEventListener("click", (event) => {
    const button = event.target.closest("[data-action]");
    if (!button) return;
    if (button.dataset.action === "edit") editRecord(button.dataset.table, button.dataset.id);
    if (button.dataset.action === "delete") deleteRecord(button.dataset.table, button.dataset.id);
  });
}

function csvEscape(value) {
  const text = String(value ?? "");
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

function downloadCsv(filename, headers, rows) {
  const content = `\ufeff${[headers, ...rows].map((row) => row.map(csvEscape).join(",")).join("\r\n")}`;
  const url = URL.createObjectURL(new Blob([content], { type: "text/csv;charset=utf-8" }));
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = filename;
  anchor.click();
  URL.revokeObjectURL(url);
}

function exportCurrent() {
  const year = state.page === "ledger" ? el("ledger-year").value : el("filter-year").value;
  const month = state.page === "ledger" ? el("ledger-month").value : el("filter-month").value;
  const suffix = `${year}${month ? `-${month}` : ""}`;
  if (state.page === "ledger") {
    const rows = ledgerRows(year, month);
    downloadCsv(`帳簿_${suffix}.csv`, ["日付", "科目", "摘要", "取引先", "金額(円)", "備考"],
      rows.map((row) => [row.date, row.subject, row.description, row.vendor, row.amount, row.note]));
    return;
  }
  const table = ["deliveries", "income", "expenses"].includes(state.page) ? state.page : "deliveries";
  const configs = {
    deliveries: {
      file: "配達記録", headers: ["date", "start_time", "duration", "platform", "type", "amount", "count", "distance", "note"],
      keys: ["date", "start_time", "duration", "platform", "type", "amount", "count", "distance", "note"],
    },
    income: {
      file: "入金記録", headers: ["date", "platform", "amount", "note"],
      keys: ["date", "platform", "amount", "note"],
    },
    expenses: {
      file: "経費記録", headers: ["date", "description", "subject", "amount", "vendor", "category"],
      keys: ["date", "description", "subject", "amount", "vendor", "category"],
    },
  };
  const config = configs[table];
  const rows = state[table].map((row) => config.keys.map((key) => row[key]));
  downloadCsv(`${config.file}_${suffix}.csv`, config.headers, rows);
  toast(`${config.file}をCSVに書き出しました`);
}

function bindCsvImport() {
  el("import-button").addEventListener("click", () => {
    if (!["deliveries", "income", "expenses"].includes(state.page)) {
      toast("配達記録・入金記録・経費記録のページを開いてから取り込んでください", true);
      return;
    }
    el("csv-file").click();
  });
  el("csv-file").addEventListener("change", async (event) => {
    const file = event.target.files[0];
    if (!file) return;
    const type = state.page;
    if (!confirm(`${file.name} を${pageNames[type]}に追加で取り込みますか？\n既存の記録は変更されません。`)) {
      event.target.value = "";
      return;
    }
    try {
      const result = await api("/api/import", {
        method: "POST",
        body: JSON.stringify({ type, content: await file.text() }),
      });
      await loadData();
      toast(`${result.imported.toLocaleString("ja-JP")} 件を取り込みました`);
    } catch (error) {
      toast(error.message, true);
    } finally {
      event.target.value = "";
    }
  });
  el("export-button").addEventListener("click", exportCurrent);
}

function bindSettings() {
  const form = el("settings-form");
  form.addEventListener("input", () => {
    const values = Object.fromEntries(new FormData(form));
    const old = state.settings;
    state.settings = { ...old, ...values };
    renderSettingsRatio();
    state.settings = old;
  });
  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    if (!form.reportValidity()) return;
    try {
      const result = await api("/api/settings", {
        method: "POST",
        body: JSON.stringify({ settings: Object.fromEntries(new FormData(form)) }),
      });
      state.settings = result.settings;
      renderAll();
      toast("設定を保存しました");
    } catch (error) {
      toast(error.message, true);
    }
  });
}

function bindEvents() {
  document.body.addEventListener("click", (event) => {
    const nav = event.target.closest("[data-nav]");
    if (nav) navigate(nav.dataset.nav);
    const clear = event.target.closest("[data-clear]");
    if (clear) {
      const form = document.querySelector(`[data-form="${clear.dataset.clear}"]`);
      const keep = { date: form.elements.namedItem("date").value || state.today };
      if (clear.dataset.clear === "deliveries") {
        keep.start_time = form.elements.namedItem("start_time").value || new Date().toTimeString().slice(0, 5);
      }
      resetForm(form, clear.dataset.clear, keep);
    }
  });
  el("apply-filter").addEventListener("click", renderDashboard);
  ["filter-year", "filter-month", "filter-platform"].forEach((id) => el(id).addEventListener("change", renderDashboard));
  ["ledger-year", "ledger-month"].forEach((id) => el(id).addEventListener("change", renderLedger));
  bindForms();
  bindTableActions();
  bindSettings();
  bindCsvImport();
}

bindEvents();
loadData();
