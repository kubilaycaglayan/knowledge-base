package com.know.logging;

import static org.assertj.core.api.Assertions.assertThat;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.get;
import static org.springframework.test.web.servlet.request.MockMvcRequestBuilders.post;
import static org.springframework.test.web.servlet.result.MockMvcResultMatchers.status;

import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.autoconfigure.security.SecurityProperties;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.core.annotation.AnnotationUtils;
import org.springframework.core.annotation.Order;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Controller;
import org.springframework.test.web.servlet.MockMvc;
import org.springframework.test.web.servlet.setup.MockMvcBuilders;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PostMapping;

@ExtendWith(OutputCaptureExtension.class)
class HttpRequestLoggingFilterTest {
  private MockMvc mvc =
      MockMvcBuilders.standaloneSetup(new ProbeController())
          .addFilters(new HttpRequestLoggingFilter())
          .build();

  @Test
  void filterOrderRunsBeforeSpringSecurityFilterChain() {
    Order order = AnnotationUtils.findAnnotation(HttpRequestLoggingFilter.class, Order.class);
    assertThat(order).isNotNull();
    assertThat(order.value()).isLessThan(SecurityProperties.DEFAULT_FILTER_ORDER);
  }

  @Test
  void logsRequestMethodPathStatusAndDuration(CapturedOutput output) throws Exception {
    mvc.perform(get("/api/v1/logging-test?secret=do-not-log")).andExpect(status().isOk());

    assertThat(output.getOut())
        .containsPattern("GET /api/v1/logging-test 200 \\([0-9]+ ms\\)")
        .doesNotContain("do-not-log");
  }

  @Test
  void logsMcpRequestMetadataWithoutLoggingBearerOrBody(CapturedOutput output) throws Exception {
    mvc.perform(post("/mcp")
            .contentType(MediaType.TEXT_PLAIN)
            .accept(MediaType.TEXT_EVENT_STREAM)
            .header("Authorization", "Bearer do-not-log-this-token")
            .header("User-Agent", "OpenAI-MCP-Scanner")
            .content("private request body"))
        .andExpect(status().isUnsupportedMediaType());

    assertThat(output.getOut())
        .contains("MCP request method=POST path=/mcp status=415")
        .contains("contentType=text/plain")
        .contains("accept=text/event-stream")
        .contains("authorization=bearer-present")
        .contains("userAgent=OpenAI-MCP-Scanner")
        .doesNotContain("do-not-log-this-token")
        .doesNotContain("private request body");
  }

  @Test
  void logsOAuthAndDiscoveryMetadataWithoutLeakingSecrets(CapturedOutput output) throws Exception {
    mvc.perform(post("/oauth2/token")
            .contentType(MediaType.APPLICATION_FORM_URLENCODED)
            .header("Authorization", "Basic c2VjcmV0LWNyZWRz")
            .header("User-Agent", "openai-mcp/1.0.0")
            .param("grant_type", "refresh_token")
            .param("refresh_token", "secret-refresh-token-value")
            .param("resource", "https://kb.example.test/mcp"))
        .andExpect(status().isOk());

    mvc.perform(post("/oauth2/revoke")
            .contentType(MediaType.APPLICATION_FORM_URLENCODED)
            .header("Authorization", "Basic c2VjcmV0LWNyZWRz")
            .header("User-Agent", "openai-mcp/1.0.0")
            .param("token", "secret-revoked-token")
            .param("token_type_hint", "refresh_token"))
        .andExpect(status().isOk());

    mvc.perform(get("/.well-known/oauth-authorization-server")
            .header("User-Agent", "openai-mcp/1.0.0"))
        .andExpect(status().isOk());

    assertThat(output.getOut())
        .contains("OAuth request method=POST path=/oauth2/token status=200")
        .contains("grantType=refresh_token")
        .contains("resource=present")
        .contains("authorization=basic-present")
        .contains("userAgent=openai-mcp/1.0.0")
        .contains("OAuth request method=POST path=/oauth2/revoke status=200")
        .contains("tokenTypeHint=refresh_token")
        .contains("OAuth request method=GET path=/.well-known/oauth-authorization-server status=200")
        .doesNotContain("c2VjcmV0LWNyZWRz")
        .doesNotContain("secret-refresh-token-value")
        .doesNotContain("secret-revoked-token");
  }

  @Controller
  static class ProbeController {
    @GetMapping("/api/v1/logging-test")
    void probe() {}

    @PostMapping(value = "/mcp", consumes = MediaType.APPLICATION_JSON_VALUE)
    void mcp(@org.springframework.web.bind.annotation.RequestBody String body) {}

    @PostMapping("/oauth2/token")
    void oauthToken() {}

    @PostMapping("/oauth2/revoke")
    void oauthRevoke() {}

    @GetMapping("/.well-known/oauth-authorization-server")
    void oauthMetadata() {}
  }
}
