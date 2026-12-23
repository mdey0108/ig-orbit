import json
import os
import tempfile
import time
from urllib.parse import parse_qs, urlparse

from playwright.sync_api import sync_playwright

EXT_DIR = r"m:\jaya-antigravity\insta-follower-manager"
ARTIFACT_DIR = r"C:\Users\mdey0\.gemini\antigravity\brain\f53b1c4e-9db0-423a-aca8-e022830d5d7d\scratch"
DOCS_SHOT_DIR = os.path.join(EXT_DIR, "docs", "screenshots")

MOCK_VIEWER = {
    "pk": "10001",
    "username": "mahesh_demo",
    "full_name": "Mahesh Demo",
    "profile_pic_url": "",
    "follower_count": 3,
    "following_count": 6,
    "is_private": False,
    "is_verified": False,
}

MOCK_FOLLOWERS = [
    {"pk": "201", "username": "priya_codes", "full_name": "Priya Sharma", "is_verified": False, "is_private": False},
    {"pk": "202", "username": "rahul_fit", "full_name": "Rahul Verma", "is_verified": False, "is_private": True},
    {"pk": "203", "username": "arjun_fan", "full_name": "Arjun Mehta", "is_verified": False, "is_private": False},
]

MOCK_FOLLOWING = [
    {"pk": "201", "username": "priya_codes", "full_name": "Priya Sharma", "is_verified": False, "is_private": False},
    {"pk": "202", "username": "rahul_fit", "full_name": "Rahul Verma", "is_verified": False, "is_private": True},
    {"pk": "301", "username": "ghost_brand", "full_name": "Ghost Brand Official", "is_verified": True, "is_private": False},
    {"pk": "302", "username": "no_followback_1", "full_name": "Inactive Account", "is_verified": False, "is_private": False},
    {"pk": "304", "username": "no_followback_2", "full_name": "Second Inactive", "is_verified": False, "is_private": False},
    {"pk": "303", "username": "close_friend_keep", "full_name": "Close Friend", "is_verified": False, "is_private": True},
]


def run_e2e():
    os.makedirs(ARTIFACT_DIR, exist_ok=True)
    os.makedirs(DOCS_SHOT_DIR, exist_ok=True)
    unfollowed_ids = []
    followed_ids = []
    profile_info_calls = []
    current_following = list(MOCK_FOLLOWING)

    with tempfile.TemporaryDirectory(prefix="ig_orbit_e2e_") as user_data_dir:
        with sync_playwright() as p:
            context = p.chromium.launch_persistent_context(
                user_data_dir,
                headless=False,
                args=[
                    "--headless=new",
                    f"--disable-extensions-except={EXT_DIR}",
                    f"--load-extension={EXT_DIR}",
                ],
            )

            def handle_ig_route(route):
                url = route.request.url
                parsed = urlparse(url)
                path = parsed.path

                if path == "/" or path == "":
                    route.fulfill(
                        status=200,
                        content_type="text/html",
                        body="""<!doctype html>
<html>
<head><title>Instagram Mock</title></head>
<body>
<script>
window.require = function(name) {
  if (name === 'DTSGInitData') return { token: 'mock_dtsg_tok' };
  if (name === 'LSD') return { token: 'mock_lsd_tok' };
  if (name === 'SiteData') return { server_revision: 1019999999 };
  if (name === 'usePolarisUnfollowMutation.graphql') return { params: { id: '999888777666555' } };
  throw new Error('Unknown module ' + name);
};
</script>
<main><h1>Instagram Logged-In Session Mock</h1></main>
</body>
</html>""",
                    )
                    return

                if path == "/api/v1/users/10001/info/":
                    # Simulate Instagram web returning 401 on /users/{id}/info/ so web_form_data + web_profile_info fallback is exercised!
                    route.fulfill(
                        status=401,
                        content_type="application/json",
                        body=json.dumps({"message": "useragent mismatch", "status": "fail"}),
                    )
                    return

                if path == "/api/v1/accounts/edit/web_form_data/":
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps({"form_data": {"username": "mahesh_demo", "first_name": "Mahesh Demo"}, "status": "ok"}),
                    )
                    return

                if path == "/api/v1/users/web_profile_info/":
                    profile_info_calls.append(url)
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps({
                            "data": {
                                "user": {
                                    "id": "10001",
                                    "username": "mahesh_demo",
                                    "full_name": "Mahesh Demo",
                                    "profile_pic_url": "",
                                    "edge_followed_by": {"count": 3},
                                    "edge_follow": {"count": 6},
                                    "is_private": False,
                                    "is_verified": False,
                                }
                            },
                            "status": "ok",
                        }),
                    )
                    return

                if path == "/api/v1/friendships/10001/following/":
                    qs = parse_qs(parsed.query)
                    max_id = qs.get("max_id", [None])[0]
                    if not max_id:
                        payload = {
                            "users": current_following[:3],
                            "next_max_id": "page_2",
                            "big_list": True,
                            "status": "ok",
                        }
                    else:
                        payload = {
                            "users": current_following[3:],
                            "next_max_id": None,
                            "big_list": False,
                            "status": "ok",
                        }
                    route.fulfill(status=200, content_type="application/json", body=json.dumps(payload))
                    return

                if path == "/api/v1/friendships/10001/followers/":
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps({
                            "users": MOCK_FOLLOWERS,
                            "next_max_id": None,
                            "big_list": False,
                            "status": "ok",
                        }),
                    )
                    return

                if path == "/api/graphql":
                    post_data = parse_qs(route.request.post_data or "")
                    friendly = post_data.get("fb_api_req_friendly_name", [""])[0]
                    doc_id = post_data.get("doc_id", [""])[0]
                    fb_dtsg = post_data.get("fb_dtsg", [""])[0]
                    lsd = post_data.get("lsd", [""])[0]
                    vars_json = json.loads(post_data.get("variables", ["{}"])[0])
                    target_id = str(vars_json.get("target_user_id") or vars_json.get("user_id") or "")
                    if friendly == "usePolarisUnfollowMutation" and target_id in ("302", "304"):
                        assert doc_id == "999888777666555", f"Expected live doc_id, got {doc_id}"
                        assert fb_dtsg == "mock_dtsg_tok", f"Expected fb_dtsg, got {fb_dtsg}"
                        assert lsd == "mock_lsd_tok", f"Expected lsd, got {lsd}"
                        unfollowed_ids.append(("graphql", target_id))
                        current_following[:] = [u for u in current_following if u["pk"] != target_id]
                        route.fulfill(
                            status=200,
                            content_type="application/json",
                            body=(
                                "for (;;);"
                                + json.dumps({"data": {"xdt_destroy_friendship": {"friendship_status": {"following": False}}}})
                                + "\n"
                                + json.dumps({"extensions": {"is_final": True}})
                            ),
                        )
                        return
                    # Force REST destroy fallback for 301
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps({"errors": [{"message": "Simulated GQL error for 301"}]}),
                    )
                    return

                if path.startswith("/api/v1/web/friendships/") and path.endswith("/unfollow/"):
                    route.fulfill(status=404, content_type="text/html", body="<!DOCTYPE html><html class='not-logged-in'></html>")
                    return

                if path.startswith("/api/v1/web/friendships/") and path.endswith("/follow/"):
                    target_id = path.strip("/").split("/")[-2]
                    followed_ids.append(target_id)
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps({"friendship_status": {"following": True}, "status": "ok"}),
                    )
                    return

                if path.startswith("/api/v1/friendships/destroy/"):
                    target_id = path.strip("/").split("/")[-1]
                    unfollowed_ids.append(("rest_destroy", target_id))
                    current_following[:] = [u for u in current_following if u["pk"] != target_id]
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body="for (;;);" + json.dumps({"friendship_status": {"following": False}, "status": "ok"}),
                    )
                    return

                if path.startswith("/api/v1/friendships/create/"):
                    target_id = path.strip("/").split("/")[-1]
                    followed_ids.append(target_id)
                    route.fulfill(
                        status=200,
                        content_type="application/json",
                        body=json.dumps({"friendship_status": {"following": True}, "status": "ok"}),
                    )
                    return

                route.fulfill(status=404, content_type="application/json", body=json.dumps({"status": "fail"}))

            context.route("https://www.instagram.com/**", handle_ig_route)
            context.add_cookies([
                {"name": "ds_user_id", "value": "10001", "domain": "www.instagram.com", "path": "/"},
                {"name": "csrftoken", "value": "mock_csrf_123", "domain": "www.instagram.com", "path": "/"},
            ])

            # Locate service worker to resolve dynamic extension ID
            sw = context.service_workers[0] if context.service_workers else context.wait_for_event("serviceworker", timeout=10000)
            ext_id = sw.url.split("/")[2]
            print("Loaded extension ID:", ext_id)

            # 1. Open mock Instagram tab and verify Shadow-DOM floating pill
            ig_page = context.new_page()
            ig_page.goto("https://www.instagram.com/", wait_until="domcontentloaded")
            ig_page.wait_for_selector("#ig-orbit-launcher-host", timeout=8000)
            print("Floating IG Orbit launcher detected on instagram.com")

            # 2. Open Popup UI and verify connection + run scan
            popup_page = context.new_page()
            popup_page.goto(f"chrome-extension://{ext_id}/src/popup/popup.html", wait_until="domcontentloaded")
            popup_page.wait_for_function(
                "() => document.getElementById('connectionPill')?.textContent === 'Connected'",
                timeout=8000,
            )
            popup_page.click("#btnScan")
            popup_page.wait_for_function(
                "() => document.getElementById('statNotBack')?.textContent === '4'",
                timeout=15000,
            )
            print("Popup scan completed: Following=6, Followers=3, Not Back=4")
            popup_page.locator(".popup-shell").screenshot(path=os.path.join(DOCS_SHOT_DIR, "popup.png"))
            popup_page.screenshot(path=os.path.join(ARTIFACT_DIR, "popup_scanned.png"))

            # 3. Open Dashboard via button or URL and verify all interactions
            dash_page = context.new_page()
            dash_page.goto(f"chrome-extension://{ext_id}/src/dashboard/dashboard.html", wait_until="domcontentloaded")
            dash_page.wait_for_function(
                "() => document.getElementById('kpiNotBack')?.textContent === '4'",
                timeout=8000,
            )

            # Protect close_friend_keep (303) via row Protect button
            rows = dash_page.locator(".user-row")
            assert rows.count() == 4, f"Expected 4 non-followers, got {rows.count()}"
            close_row = dash_page.locator(".user-row", has_text="@close_friend_keep")
            close_row.get_by_role("button", name="Protect").click()
            dash_page.wait_for_function(
                "() => document.getElementById('kpiWhitelisted')?.textContent === '1'",
                timeout=5000,
            )
            print("Whitelist protection verified for @close_friend_keep")

            # Speed up delay slightly in Settings for E2E bulk queue run
            dash_page.click("#btnOpenSettings")
            dash_page.fill("#setMinDelaySec", "2")
            dash_page.fill("#setMaxDelaySec", "2")
            dash_page.click("#btnSaveSettings")

            # Select All (skips whitelisted 303 and verified 301, selects 302 and 304)
            dash_page.click("#btnSelectAll")
            btn_text = dash_page.locator("#btnBulkUnfollow").text_content()
            assert "Unfollow Selected (2)" in btn_text, f"Expected 2 eligible selected, got {btn_text}"

            dash_page.set_viewport_size({"width": 1280, "height": 840})
            dash_page.screenshot(path=os.path.join(DOCS_SHOT_DIR, "dashboard.png"))
            dash_page.screenshot(path=os.path.join(ARTIFACT_DIR, "dashboard_ready.png"))

            # Verify About & Creator branding dialog
            dash_page.click("#btnOpenAbout")
            dash_page.wait_for_selector("#aboutModal:not(.hidden)")
            about_text = dash_page.locator("#aboutModal").text_content()
            assert "Mahesh Kumar Dey" in about_text and "@mdey0108" in about_text
            dash_page.screenshot(path=os.path.join(ARTIFACT_DIR, "about_modal.png"))
            dash_page.click("#btnDoneAbout")
            dash_page.wait_for_selector("#aboutModal", state="hidden")
            print("About & creator branding dialog verified")

            # Confirm and execute safe multi-account bulk unfollow (302 -> 2s timer -> 304)
            calls_before_queue = len(profile_info_calls)
            dash_page.click("#btnBulkUnfollow")
            dash_page.wait_for_selector("#confirmModal:not(.hidden)")
            dash_page.click("#btnStartBulkConfirmed")

            # Verify timer shows and then advances automatically to complete all 2 unfollows
            dash_page.wait_for_function(
                "() => document.getElementById('kpiNotBack')?.textContent === '2'",
                timeout=16000,
            )
            assert unfollowed_ids == [("graphql", "302"), ("graphql", "304")], (
                f"Expected multi-account queue [('graphql', '302'), ('graphql', '304')], got {unfollowed_ids}"
            )
            assert len(profile_info_calls) == calls_before_queue, (
                f"Expected zero web_profile_info calls during unfollow queue, got {len(profile_info_calls) - calls_before_queue}"
            )
            print("Multi-account bulk unfollow verified across live countdown timer (302 -> 304) with zero GET_VIEWER spam")

            # Switch to Fans tab and Follow Back @arjun_fan (203)
            dash_page.locator(".tab-btn[data-tab='fans']").click()
            dash_page.locator(".user-row", has_text="@arjun_fan").get_by_role("button", name="Follow Back").click()
            dash_page.wait_for_function(
                "() => document.getElementById('kpiMutuals')?.textContent === '3'",
                timeout=8000,
            )
            assert followed_ids == ["203"], f"Expected ['203'] followed, got {followed_ids}"
            print("Fans follow-back verified for @arjun_fan (203)")

            # Switch to Not Following Back and test REST destroy fallback unfollow on @ghost_brand (301)
            dash_page.locator(".tab-btn[data-tab='notFollowingBack']").click()
            dash_page.locator(".user-row", has_text="@ghost_brand").get_by_role("button", name="Unfollow").click()
            dash_page.wait_for_function(
                "() => document.getElementById('kpiNotBack')?.textContent === '1'",
                timeout=8000,
            )
            assert ("rest_destroy", "301") in unfollowed_ids, f"Expected REST destroy fallback for 301, got {unfollowed_ids}"
            print("REST /api/v1/friendships/destroy fallback verified for @ghost_brand (301)")

            # Check Activity Log tab
            dash_page.locator(".tab-btn[data-tab='logs']").click()
            assert dash_page.locator(".log-row").count() == 4, "Expected 4 activity log entries"
            dash_page.screenshot(path=os.path.join(ARTIFACT_DIR, "dashboard_logs.png"))
            print("Activity log verified (4 entries)")

            context.close()
    print("ALL E2E CHROMIUM EXTENSION TESTS PASSED!")


if __name__ == "__main__":
    run_e2e()
