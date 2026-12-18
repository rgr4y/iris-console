<script setup>
import IamCheck from "./IamCheck.vue";
import { ref, computed } from "vue";
import Operations from "./Operations.vue";
import Releases from "./Releases.vue";
import Access from "./Access.vue";
import { load, change } from "./api.js";
const state = ref(null),
  busy = ref(false),
  error = ref(""),
  message = ref(""),
  metric = ref(0),
  focus = ref(30),
  range = ref(1);
const routes = {
  overview: "grid",
  services: "cpu",
  releases: "layers",
  logs: "terminal",
  storage: "database",
  access: "people",
  audit: "clock-history",
  settings: "gear",
};
const needs = {
  services: "compute.read",
  logs: "logs.read",
  releases: "releases.read",
  storage: "inventory.read",
  access: "access.read",
  audit: "audit.read",
};
const can = (key) => state.value?.permissions.includes(key);
const visible = computed(() =>
  Object.fromEntries(
    Object.entries(routes).filter(
      ([name]) =>
        !needs[name] ||
        can(needs[name]) || (name==="access"&&state.value?.google) ||
        (name === "storage" && can("secrets.list")),
    ),
  ),
);
const route = ref(location.hash.slice(1) || "overview");
const page = computed(() =>
  Object.hasOwn(visible.value, route.value) ? route.value : "overview",
);
window.onhashchange = () => {
  route.value = location.hash.slice(1);
  message.value = "";
  error.value = "";
  window.scrollTo(0, 0);
};
async function refresh(actor) {
  busy.value = true;
  error.value = "";
  message.value = "";
  if (state.value?.actor !== actor) state.value = null;
  try {
    state.value = await load(actor);
    sessionStorage.setItem("demo", actor);
    if (page.value !== route.value) location.hash = "overview";
  } catch (err) {
    error.value = err.message;
  } finally {
    busy.value = false;
  }
}
async function submit(input) {
  if (busy.value) return;
  if (
    input.action === "compute.scale" &&
    !confirm(
      "Simulate scaling " +
        input.resource +
        " in production to " +
        input.min +
        "–" +
        input.max +
        " instances?",
    )
  )
    return;
  busy.value = true;
  error.value = "";
  message.value = "";
  try {
    await change(state.value, input);
    state.value = await load(state.value.actor);
    message.value = "Simulation saved · " + input.resource;
  } catch (err) {
    error.value = err.message;
  } finally {
    busy.value = false;
  }
}
const authenticating=ref(false)
async function login(logout=false){
 authenticating.value=true;busy.value=true;error.value="";message.value=""
 try{
 const response=await fetch("/api/google/"+(logout?"logout":"login"),{method:"POST",headers:{"Content-Type":"application/json","X-Iris-Login":"explicit"},body:"{}"})
 const result=await response.json()
 if(!response.ok)throw Error(result.error.message)
 const actor=logout?"admin":"google"
 sessionStorage.setItem("demo",actor)
 state.value=null
 await refresh(actor)
 if(state.value)location.hash=logout?"overview":"access"
 }catch(err){error.value=err.message}
 finally{authenticating.value=false;busy.value=false}
}
refresh(sessionStorage.getItem("demo") || "admin");
const metrics = computed(() => [
  ["Requests", state.value.requests[range.value].at(-1), "req/min"],
  ["P95 latency", 182, "ms"],
  ["Error rate", 0.08, "%"],
  [
    "Instances",
    state.value.resources.find((row) => row.id === "notarydash-web")?.min || 2,
    "minimum",
  ],
]);
const series = computed(() => {
  if (metric.value === 0) {
    const counts = state.value.requests[range.value];
    return [counts[0], ...counts];
  }
  return Array.from({ length: 31 }, (_, index) => {
    const value = metrics.value[metric.value][1];
    if (metric.value === 3 || index === 30) return value;
    return Number(
      (value * (1 + Math.sin(index * range.value) * 0.22)).toFixed(
        metric.value === 2 ? 2 : 0,
      ),
    );
  });
});
const max = computed(() => Math.max(0.1, ...series.value) * 1.1);
const points = computed(() =>
  series.value.map((value, index) => [
    index * 30,
    140 - (value / max.value) * 135,
  ]),
);
const time = (index) => {
  const minutes = 14 * 60 - range.value * 60 + index * range.value * 2;
  return (
    String(Math.floor(minutes / 60)).padStart(2, "0") +
    ":" +
    String(minutes % 60).padStart(2, "0")
  );
};
const ticks = computed(() =>
  range.value === 1
    ? ["13:00", "13:15", "13:30", "13:45", "14:00"]
    : ["08:00", "09:30", "11:00", "12:30", "14:00"],
);
</script>
<template>
  <header>
    <strong><i class="bi bi-layers-fill text-primary"></i> Iris</strong>
    <span class="ms-auto text-secondary small d-none d-md-inline">{{
      state?.google?"Google IAM · Mock stack":state?.iamMode === "google" ? "Live IAM · Demo stack" : "Simulation"
    }}</span>
    <select
      v-if="state && !state.google"
      class="form-select w-auto"
      :value="state.actor"
      aria-label="Demo identity"
      :disabled="busy"
      @change="refresh($event.target.value)"
    >
      <option v-for="user in state.identities" :key="user.id" :value="user.id">
        {{ user.name }}
      </option>
    </select>
    <button v-if="state?.iamMode!=='google'" :disabled="busy" class="btn btn-primary ms-auto ms-md-0" @click="login(Boolean(state?.google))">{{state?.google?'Sign out':authenticating?'Signing in…':'Sign in with Google'}}</button>
    <button v-if="!state && !busy" class="btn btn-light" @click="login(true)">Return to demo</button>
    <button v-if="state"
      class="btn btn-outline-secondary"
      :disabled="busy"
      aria-label="Refresh"
      @click="refresh(state?.actor || 'admin')"
    >
      <i class="bi bi-arrow-clockwise"></i>
    </button>
  </header>
  <div v-if="!state" class="p-5">{{ error || "Loading NotaryDash…" }}</div>
  <div v-else class="shell">
    <aside>
      <small>Workspace</small>
      <h5>NotaryDash</h5>
      <nav class="nav nav-pills">
        <a
          class="nav-link"
          v-for="(icon, name) in visible"
          :key="name"
          :href="'#' + name"
          :class="{ active: page === name }"
          :aria-current="page === name ? 'page' : null"
          ><i class="bi" :class="'bi-' + icon"></i
          >{{ name === "storage" ? "Inventory" : name }}</a
        >
      </nav>
      <small>Project</small><span>notarydash · us-west1</span>
    </aside>
    <main>
      <div class="small text-secondary mb-3">
        Google Cloud　/　notarydash　/　us-west1
      </div>
      <div class="d-flex align-items-center gap-3 flex-wrap">
        <h1>
          {{
            page === "overview"
              ? "NotaryDash"
              : page === "storage"
                ? "Inventory"
                : page
          }}
        </h1>
        <a
          class="btn btn-primary ms-sm-auto"
          v-if="page === 'overview' && can('releases.read')"
          href="#releases"
          >Review releases　<i class="bi bi-arrow-up-right"></i
        ></a>
      </div>
      <p class="text-secondary my-3">
        <template v-if="state.google">{{state.users[0].email}} · notarydash-web · IAM snapshot expires {{new Date(state.expires).toLocaleTimeString()}} · Simulated changes only</template>
        <template v-else>Production · Simulated resources and identities · No live changes</template>
      </p>
      <div v-if="authenticating" role="status" class="alert alert-info">Complete Google sign-in in your default browser, then return here. Iris checks only the web service’s IAM permissions.</div>
      <div v-if="error" role="alert" class="alert alert-danger">
        {{ error }}
      </div>
      <div v-if="message" role="status" class="alert alert-success">
        {{ message }}
      </div>
      <section
        v-if="page === 'overview' && can('metrics.read')"
        class="card mb-4"
      >
        <div class="d-flex justify-content-between align-items-center">
          <h2>Service health</h2>
          <label class="d-flex align-items-center gap-2 small text-secondary"
            ><span>Time range · UTC</span
            ><select
              v-model.number="range"
              class="form-select form-select-sm w-auto"
              @change="focus = 30"
            >
              <option :value="1">Last hour</option>
              <option :value="6">Last 6 hours</option>
            </select></label
          >
        </div>
        <div class="stats">
          <button
            v-for="([title, value, unit], index) in metrics"
            :key="title"
            :aria-pressed="index === metric"
            @click="
              metric = index;
              focus = 30;
            "
          >
            {{ title
            }}<strong
              >{{ value.toLocaleString("en-US") }}
              <small>{{ unit }}</small></strong
            >
          </button>
        </div>
        <div class="text-secondary small mt-3">
          {{ time(focus) }} UTC · {{ series[focus] }} {{ metrics[metric][2] }}
        </div>
        <svg
          viewBox="0 0 900 145"
          preserveAspectRatio="none"
          tabindex="0"
          role="slider"
          :aria-label="metrics[metric][0]"
          aria-valuemin="0"
          aria-valuemax="30"
          :aria-valuenow="focus"
          :aria-valuetext="
            time(focus) + ' ' + series[focus] + ' ' + metrics[metric][2]
          "
          @keydown.left.prevent="focus = Math.max(0, focus - 1)"
          @keydown.right.prevent="focus = Math.min(30, focus + 1)"
          @keydown.home.prevent="focus = 0"
          @keydown.end.prevent="focus = 30"
          @pointermove="
            focus = Math.max(
              0,
              Math.min(
                30,
                Math.round(
                  ($event.offsetX / $event.currentTarget.clientWidth) * 30,
                ),
              ),
            )
          "
          @pointerleave="focus = 30"
        >
          <defs>
            <linearGradient id="fill" x2="0" y2="1">
              <stop stop-color="currentColor" stop-opacity=".26" />
              <stop offset="1" stop-color="currentColor" stop-opacity="0" />
            </linearGradient>
          </defs>
          <polygon
            :points="points.join(' ') + ' 900,145 0,145'"
            fill="url(#fill)"
          />
          <polyline
            :points="points.join(' ')"
            vector-effect="non-scaling-stroke"
            stroke="currentColor"
            stroke-width="2.5"
            fill="none"
          />
          <line
            :x1="focus * 30"
            :x2="focus * 30"
            y2="145"
            stroke="currentColor"
            stroke-dasharray="4 4"
          />
        </svg>
        <div class="d-flex justify-content-between small text-secondary">
          <span v-for="tick in ticks" :key="tick">{{ tick }}</span>
        </div>
      </section>

      <Releases
        v-if="['overview', 'releases'].includes(page) && can('releases.read')"
        :key="page + state.actor"
        :state="state"
        :busy="busy"
        :compact="page === 'overview'"
        @action="submit"
      />
      <section
        v-if="
          page === 'overview' && !can('metrics.read') && !can('releases.read')
        "
        class="card"
      >
        This identity has no overview permissions. Check Settings for effective
        access.
      </section>
      <Access
        v-if="page === 'access'" :key="state.actor"
        :state="state"
        :busy="busy"
        @action="submit"
      />
      <section v-if="page === 'audit'" class="card">
        <h2 class="mb-3">Operator activity</h2>
        <p v-if="!state.audit.length">
          Changes and rejected actions will appear here.
        </p>
        <div
          v-for="row in state.audit"
          :key="row.id"
          class="py-3 border-top text-break"
        >
          <strong
            :class="row.status === 'Applied' ? 'text-success' : 'text-danger'"
            >{{ row.status }}</strong
          >
          · {{ row.actor }} · {{ row.target }}
          <div>{{ row.detail }}</div>
          <small class="text-secondary"
            >{{ row.time }} · {{ row.method }} {{ row.path }}</small
          >
        </div>
      </section>
      <Operations
        v-if="['services', 'logs', 'storage', 'settings'].includes(page)"
        :key="page + state.actor"
        :page="page"
        :state="state"
        :busy="busy"
        @action="submit"
      />
      <IamCheck v-if="!state.google && page === 'settings'" :key="state.actor" :state="state" />
      <section v-if="page === 'settings'" class="card mt-3">
        <h2>Effective permissions</h2>
        <div class="mt-2">
          <code class="me-3" v-for="key in state.permissions" :key="key">{{
            key
          }}</code>
        </div>
      </section>
    </main>
  </div>
</template>
