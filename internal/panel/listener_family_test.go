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
