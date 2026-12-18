<script setup>
import { ref, computed } from "vue";
const props = defineProps({ state: Object });
const live = computed(() => props.state.iamMode === "google");
const keys = ["run.services.get", "run.services.update", "run.revisions.list"];
const result = ref(null),
  error = ref(""),
  pending = ref(false);
async function run() {
  pending.value = true;
  result.value = null;
  error.value = "";
  try {
    const response = await fetch(
      "/v2/projects/notarydash/locations/us-west1/services/notarydash-web:testIamPermissions",
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "X-Iris-IAM": live.value ? "google" : "fixture",
          ...(live.value ? {} : { "X-Iris-Demo-Actor": props.state.actor }),
        },
        body: JSON.stringify({ permissions: keys }),
      },
    );
    const payload = await response.json();
    if (!response.ok) throw Error(payload.error.message);
    result.value = payload.permissions;
  } catch (err) {
    error.value = err.message;
  } finally {
    pending.value = false;
  }
}
</script>
<template>
  <section class="card mt-3">
    <div class="d-flex align-items-center flex-wrap gap-2 mb-3">
      <h2>IAM permission check</h2>
      <span
        class="badge"
        :class="live ? 'text-bg-warning' : 'text-bg-secondary'"
        >{{ live ? "Live Google API" : "Fixture" }}</span
      >
    </div>
    <p>notarydash-web · us-west1 · Read-only check</p>
    <p v-if="live" class="alert alert-warning">
      Checks the Google credential supplied at startup. Switching demo
      identities has no effect on this result. All resource operations remain
      simulated.
    </p>
    <div v-else>
      <p>
        Testing the simulated IAM ceiling for {{ state.actor }}. For Google, run
        the following in the Iris project with your account and open
        <a href="http://127.0.0.1:4785/#settings">the live IAM tester</a>.
      </p>
      <pre class="bg-light p-2 rounded">
gcloud auth print-access-token YOUR_ACCOUNT | npm run iam</pre>
    </div>
    <button
      class="btn btn-primary align-self-start"
      :disabled="pending"
      @click="run"
    >
      {{
        pending
          ? "Checking…"
          : live
            ? "Check Google IAM"
            : "Check fixture permissions"
      }}
    </button>
    <div v-if="error" role="alert" class="alert alert-danger mt-3">
      {{ error }}
    </div>
    <div v-if="result" role="status" class="mt-3">
      <div
        v-for="key in keys"
        :key="key"
        class="border-top d-flex flex-wrap justify-content-between py-2"
      >
        <code>{{ key }}</code
        ><strong
          :class="result.includes(key) ? 'text-success' : 'text-secondary'"
          >{{ result.includes(key) ? "Granted" : "Not returned" }}</strong
        >
      </div>
      <small
        >An empty result can also mean the resource is unavailable. This check
        does not grant access.</small
      >
    </div>
  </section>
</template>
