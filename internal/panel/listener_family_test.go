package panel

import (
	"fmt"
	"testing"

	"github.com/stretchr/testify/require"
)

func TestListenerFamilyBind(t *testing.T) {
	for ip, bind := range map[string]string{
		"*": ":443", "0.0.0.0": "0.0.0.0:443", "::": "[::]:443",
		"ipv6-only": "[::]:443 v6only", "dual-stack": "[::]:443 v4v6",
		"2001:db8::1": "[2001:db8::1]:443",
	} {
		t.Run(ip, func(t *testing.T) {
			_, rendered := renderPayload(t, fmt.Sprintf(`{"listener_ip":%q,"match_mode":"fallback","target_host":"192.0.2.1","target_port":443}`, ip))
			require.Contains(t, rendered.Config, "    bind "+bind+"\n")
			require.Contains(t, rendered.Config, "192.0.2.1:443")
		})
	}
}

func TestListenerFamilyOverlap(t *testing.T) {
	for _, tc := range []struct {
		left, right string
		conflict    bool
	}{
		{"*", listenerIPv6Only, false},
		{"0.0.0.0", "2001:db8::1", false},
		{"192.0.2.1", listenerIPv6Only, false},
		{"*", "192.0.2.1", true},
		{listenerIPv6Only, "2001:db8::1", true},
		{listenerDualStack, "*", true},
		{listenerDualStack, listenerIPv6Only, true},
		{"::", "192.0.2.1", true},
	} {
		t.Run(tc.left+"_"+tc.right, func(t *testing.T) {
			a, b := fallbackRoute(testRouteID), fallbackRoute(reviewRouteID)
			a.ListenerIP, b.ListenerIP = tc.left, tc.right
			got, err := RenderHAProxyConfig([]Route{a, b})
			if tc.conflict {
				require.ErrorContains(t, err, "overlap")
				return
			}
			require.NoError(t, err)
			for _, ip := range []string{tc.left, tc.right} {
				require.Contains(t, got.Config, "frontend "+frontendRuntimeName(ip, 443)+"\n")
				require.Contains(t, got.Config, "    bind "+renderBind(ip, 443)+"\n")
			}
		})
	}
}

func TestListenerFamilyKernelLimits(t *testing.T) {
	const payload = `{"listener_ip":%q,"match_mode":"fallback","target_host":"192.0.2.1","target_port":443,"shaper_mode":"kernel","client_upload_mbps":10}`
	_, err := validatePayload(t, fmt.Sprintf(payload, listenerIPv6Only))
	require.ErrorContains(t, err, ipv6OnlyKernelError)
	route := fallbackRoute(testRouteID)
	route.ListenerIP, route.ShaperMode = listenerIPv6Only, ShaperModeKernel
	limit := int64(10)
	route.ClientDownloadMbps = &limit
	_, err = RenderHAProxyConfig([]Route{route})
	require.ErrorContains(t, err, ipv6OnlyKernelError)
	route.ShaperMode = ShaperModeHAProxy
	got, err := RenderHAProxyConfig([]Route{route})
	require.NoError(t, err)
	require.Contains(t, got.Config, "filter bwlim-out")
	for listener, marker := range map[string]string{"*": "0.0.0.0", listenerDualStack: "::", "2001:db8::1": "2001:db8::1"} {
		_, rendered := renderPayload(t, fmt.Sprintf(payload, listener))
		require.Contains(t, rendered.Config, "# nf-kernel-shaper listen="+marker+" ")
	}
}
