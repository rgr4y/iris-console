<script setup>
import { ref, computed, watch } from "vue";
const props = defineProps({
  state: { type: Object, required: true },
  busy: Boolean,
});
const emit = defineEmits(["action"]);
const selectedId = ref(props.state.users[0]?.id || "");
const sets = ref([]),
  grants = ref([]),
  denies = ref([]);
const user = computed(() =>
  props.state.users.find((person) => person.id === selectedId.value),
);
const locked = computed(
  () =>
    !user.value ||
    !props.state.google && (user.value.id === props.state.actor ||
    !props.state.permissions.includes("access.update")),
);
const inherited = computed(
  () => new Set(sets.value.flatMap((name) => props.state.sets[name] || [])),
);
const effective = computed(
  () =>
    new Set(
      (user.value?.base || []).filter(
        (permission) =>
          (inherited.value.has(permission) ||
            grants.value.includes(permission)) &&
          !denies.value.includes(permission),
      ),
    ),
);
function reset() {
  sets.value = [...(user.value?.sets || [])];
  grants.value = [...(user.value?.grants || [])];
  denies.value = [...(user.value?.denies || [])];
}
watch(user, reset, { immediate: true });
function toggleSet(name) {
  sets.value = sets.value.includes(name)
    ? sets.value.filter((item) => item !== name)
    : [...sets.value, name];
}
function override(permission, value) {
  grants.value = grants.value.filter((item) => item !== permission);
  denies.value = denies.value.filter((item) => item !== permission);
  if (value === "grant") grants.value.push(permission);
  if (value === "deny") denies.value.push(permission);
}
function setting(permission) {
  return denies.value.includes(permission)
    ? "deny"
    : grants.value.includes(permission)
      ? "grant"
      : "default";
}
function save() {
  if (!locked.value && !props.busy)
    emit("action", {
      action: "access.update",
      resource: user.value.id,
      sets: sets.value,
      grants: grants.value,
      denies: denies.value,
    });
}
</script>
<template>
  <div class="access-page">
    <div class="intro">
      <div>
        <span class="eyebrow">WORKSPACE ACCESS</span>
        <h2>Permissions</h2>
        <p v-if="state.google">Test permission sets and overrides against your Google IAM ceiling. Changes last only for this session.</p><p v-else>Choose a developer to review their access and permission sets.</p>
      </div>
      <span class="sample-pill">Access controls</span>
    </div>
    <div class="access-layout">
      <div class="panel people">
        <h3>
          Developers <span>{{ state.users.length }}</span>
        </h3>
        <button
          v-for="person in state.users"
          :key="person.id"
          class="person"
          :class="{ selected: person.id === selectedId }"
          @click="selectedId = person.id"
        >
          <span class="avatar">{{ person.name.slice(0, 1).toUpperCase() }}</span
          ><span
            ><strong>{{ person.name }}</strong
            ><small>{{ person.email }}</small></span
          ><i class="bi bi-chevron-right"></i>
        </button>
      </div>
      <div v-if="user" class="details">
        <section class="panel summary">
          <div>
            <span class="eyebrow">DEVELOPER</span>
            <h3>{{ user.name }}</h3>
            <p>{{ user.email }}</p>
          </div>
          <span class="effective-count"
            >{{ effective.size }} effective permissions</span
          >
        </section>
        <div v-if="state.google" class="notice">Google checked run.services.get, run.services.update and run.revisions.list on notarydash-web. Rollback requires update and revision listing. Other capabilities stay disabled. An empty result can also mean the service is unavailable.</div>
        <div v-else-if="user.id === state.actor" class="notice">
          <i class="bi bi-lock"></i> Your own permissions are read-only.
        </div>
        <div
          v-else-if="!state.permissions.includes('access.update')"
          class="notice"
        >
          <i class="bi bi-lock"></i> You can review permissions, but cannot edit
          them.
        </div>
        <section class="panel">
          <div class="section-title">
            <div>
              <h3>Permission sets</h3>
              <p>Sets grant permissions within the developer’s IAM ceiling.</p>
            </div>
          </div>
          <div class="set-grid">
            <label
              v-for="(permissions, name) in state.sets"
              :key="name"
              class="set-option"
              ><input
                type="checkbox"
                class="form-check-input"
                :checked="sets.includes(name)"
                :disabled="locked || busy"
                @change="toggleSet(name)"
              /><span
                ><strong>{{ name }}</strong
                ><small>{{ permissions.length }} permissions</small></span
              ></label
            >
          </div>
        </section>
        <section class="panel matrix">
          <div class="section-title">
            <div>
              <h3>Individual permissions</h3>
              <p>
                Overrides apply after permission sets. Deny takes precedence.
              </p>
            </div>
          </div>
          <div class="table-responsive">
            <table class="table align-middle">
              <thead>
                <tr>
                  <th>Permission</th>
                  <th>IAM ceiling</th>
                  <th>Override</th>
                  <th>Effective</th>
                </tr>
              </thead>
              <tbody>
                <tr
                  v-for="(description, permission) in state.catalog"
                  :key="permission"
                >
                  <td>
                    <strong>{{ permission }}</strong
                    ><small>{{ description }}</small>
                  </td>
                  <td>
                    <span
                      :class="
                        user.base.includes(permission) ? 'allowed' : 'muted'
                      "
                      >{{
                        state.google && !["compute.read","compute.scale","releases.read","releases.rollback"].includes(permission) ? "Not checked" : user.base.includes(permission)
                          ? "Available"
                          : "Unavailable"
                      }}</span
                    >
                  </td>
                  <td>
                    <select
                      class="form-select form-select-sm"
                      :value="setting(permission)"
                      :disabled="locked || busy"
                      :aria-label="`Override for ${permission}`"
                      @change="override(permission, $event.target.value)"
                    >
                      <option value="default">Default</option>
                      <option
                        value="grant"
                        :disabled="
                          permission.startsWith('access.') ||
                          !user.base.includes(permission)
                        "
                      >
                        Grant
                      </option>
                      <option value="deny">Deny</option>
                    </select>
                  </td>
                  <td>
                    <span
                      :class="effective.has(permission) ? 'allowed' : 'muted'"
                      >{{
                        effective.has(permission) ? "Allowed" : "No access"
                      }}</span
                    >
                  </td>
                </tr>
              </tbody>
            </table>
          </div>
          <div class="actions">
            <button
              class="btn btn-light"
              :disabled="locked || busy"
              @click="reset"
            >
              Discard</button
            ><button
              class="btn iris-action"
              :disabled="locked || busy"
              @click="save"
            >
              {{ busy ? "Saving…" : state.google?"Apply to simulation":"Save changes" }}
            </button>
          </div>
        </section>
      </div>
      <section v-else class="panel">
        Choose a developer to review permissions.
      </section>
    </div>
  </div>
</template>
<style scoped>
.access-layout > * {
  min-width: 0;
}
.access-page {
  color: #202039;
}
.intro {
  display: flex;
  justify-content: space-between;
  align-items: flex-start;
  margin-bottom: 24px;
}
.intro h2 {
  font-weight: 700;
  letter-spacing: -0.04em;
  font-size: 30px;
  margin: 5px 0;
}
.intro p,
.section-title p,
.summary p {
  color: #61647b;
  font-size: 13px;
  margin: 5px 0 0;
}
.eyebrow {
  font-size: 10px;
  letter-spacing: 0.1em;
  font-weight: 800;
  color: #777a91;
}
.sample-pill,
.effective-count {
  font-size: 12px;
  font-weight: 700;
  color: #5944db;
  background: #f0eeff;
  border-radius: 30px;
  padding: 8px 12px;
}
.access-layout {
  display: grid;
  grid-template-columns: 250px minmax(0, 1fr);
  gap: 20px;
  align-items: start;
}
.panel {
  background: #fff;
  border: 1px solid #dfe1ec;
  border-radius: 16px;
  padding: 22px;
  margin-bottom: 16px;
}
.panel h3 {
  font-size: 16px;
  font-weight: 700;
  margin: 0;
}
.people {
  padding: 16px 10px;
}
.people h3 {
  padding: 6px 10px 16px;
}
.people h3 span {
  color: #87899c;
  font-size: 12px;
  margin-left: 5px;
}
.person {
  border: 0;
  background: transparent;
  width: 100%;
  text-align: left;
  display: flex;
  align-items: center;
  gap: 10px;
  padding: 10px;
  border-radius: 9px;
  color: #202039;
}
.person:hover,
.person.selected {
  background: #f0eeff;
}
.person > span:nth-child(2) {
  min-width: 0;
  flex: 1;
}
.person strong,
.person small,
.set-option strong,
.set-option small,
td small {
  display: block;
}
.person strong,
.set-option strong {
  font-size: 13px;
}
.person small,
.set-option small,
td small {
  font-size: 11px;
  color: #777a91;
  overflow: hidden;
  text-overflow: ellipsis;
}
.person i {
  font-size: 11px;
  color: #777a91;
}
.avatar {
  display: grid;
  place-items: center;
  background: #e9e6ff;
  color: #5944db;
  width: 34px;
  height: 34px;
  border-radius: 50%;
  font-size: 13px;
  font-weight: 700;
  flex: none;
}
.summary {
  display: flex;
  justify-content: space-between;
  align-items: center;
}
.summary h3 {
  font-size: 20px;
  margin-top: 4px;
}
.notice {
  background: #f7f6ff;
  border: 1px solid #ded9fa;
  border-radius: 10px;
  padding: 13px 16px;
  font-size: 13px;
  margin-bottom: 16px;
  color: #5944db;
}
.notice i {
  margin-right: 7px;
}
.section-title {
  margin-bottom: 18px;
}
.set-grid {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 10px;
}
.set-option {
  border: 1px solid #e1e2eb;
  padding: 12px;
  border-radius: 10px;
  display: flex;
  gap: 10px;
  align-items: flex-start;
}
.form-check-input:checked {
  background-color: #5944db;
  border-color: #5944db;
}
.table {
  font-size: 12px;
  color: #202039;
  margin: 0;
}
.table th {
  font-size: 10px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: #777a91;
  font-weight: 700;
  white-space: nowrap;
}
.table td,
.table th {
  padding: 13px 10px;
  border-color: #edeef3;
}
.table select {
  min-width: 110px;
  font-size: 12px;
}
.allowed {
  color: #087657;
  font-weight: 700;
}
.muted {
  color: #85889b;
}
.actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 20px;
}
.actions .btn {
  font-size: 13px;
  font-weight: 700;
  padding: 9px 16px;
}
.iris-action {
  color: white;
  background: #5944db;
}
.iris-action:hover {
  color: white;
  background: #4935c3;
}
.person:focus-visible,
button:focus-visible,
select:focus-visible,
input:focus-visible {
  outline: 3px solid #5944db;
  outline-offset: 2px;
}
@media (max-width: 760px) {
  .access-layout {
    grid-template-columns: 1fr;
  }
  .people {
    display: flex;
    overflow: auto;
    gap: 4px;
  }
  .people h3 {
    display: none;
  }
  .person {
    width: auto;
    min-width: 180px;
  }
  .intro {
    gap: 10px;
  }
  .intro h2 {
    font-size: 25px;
  }
  .panel {
    padding: 16px;
  }
}
</style>
