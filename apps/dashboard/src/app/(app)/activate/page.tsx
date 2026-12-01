import {
  ActivateForm,
  type ActivateState,
} from "@/components/ActivateForm";
import { PageHeader } from "@/components/PageHeader";
import { approveDeviceForUser } from "@/lib/device-approve";
import { requireUser } from "@/lib/session";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * SSO-gated device activation (spec §4.3). A signed-in dev enters the code that
 * `npx @mnl-dev-telemetry/setup` printed; the token is minted for *this* session's user
 * — the identity is never taken from the request.
 */
export default async function ActivatePage() {
  await requireUser();

  async function approve(
    _state: ActivateState,
    formData: FormData,
  ): Promise<ActivateState> {
    "use server";
    const user = await requireUser();
    const result = await approveDeviceForUser({
      userCode: String(formData.get("user_code") ?? ""),
      userId: user.id,
      label: String(formData.get("label") ?? "") || null,
    });
    if (result.ok) {
      return {
        ok: true,
        message: `Approved. Token "${result.label}" issued. Go back to the CLI. It will finish on its own.`,
      };
    }
    return { ok: false, message: result.error };
  }

  return (
    <>
      <PageHeader
        title="Activate device"
        description="Authorize a machine's agent with the code its setup shows."
      />
      <div className="page-body">
        <section className="panel" style={{ maxWidth: 460 }}>
          <div className="panel-body">
            <p className="panel-note">
              Run <code>npx @mnl-dev-telemetry/setup</code> on your machine,
              then enter the code it shows here.
            </p>
            <ActivateForm action={approve} />
          </div>
        </section>
      </div>
    </>
  );
}
