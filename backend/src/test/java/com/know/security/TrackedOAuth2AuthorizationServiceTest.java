package com.know.security;

import static org.junit.jupiter.api.Assertions.assertFalse;
import static org.junit.jupiter.api.Assertions.assertNull;
import static org.junit.jupiter.api.Assertions.assertTrue;
import static org.mockito.ArgumentMatchers.any;
import static org.mockito.ArgumentMatchers.anyString;
import static org.mockito.ArgumentMatchers.eq;
import static org.mockito.Mockito.mock;
import static org.mockito.Mockito.verify;
import static org.mockito.Mockito.when;

import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.time.Instant;
import java.util.HexFormat;
import org.junit.jupiter.api.Test;
import org.junit.jupiter.api.extension.ExtendWith;
import org.springframework.boot.test.system.CapturedOutput;
import org.springframework.boot.test.system.OutputCaptureExtension;
import org.springframework.jdbc.core.JdbcTemplate;
import org.springframework.jdbc.core.ResultSetExtractor;
import org.springframework.security.oauth2.core.AuthorizationGrantType;
import org.springframework.security.oauth2.core.OAuth2AccessToken;
import org.springframework.security.oauth2.core.OAuth2RefreshToken;
import org.springframework.security.oauth2.core.endpoint.OAuth2AuthorizationRequest;
import org.springframework.security.oauth2.core.endpoint.OAuth2ParameterNames;
import org.springframework.security.oauth2.server.authorization.OAuth2Authorization;
import org.springframework.security.oauth2.server.authorization.OAuth2AuthorizationService;
import org.springframework.security.oauth2.server.authorization.OAuth2TokenType;

@ExtendWith(OutputCaptureExtension.class)
class TrackedOAuth2AuthorizationServiceTest {
  @Test
  void redeemedCodeWithoutStoredPkceRequestIsRejectedAndAuthorizationRemoved(
      CapturedOutput output) {
    JdbcTemplate jdbc = mock(JdbcTemplate.class);
    OAuth2AuthorizationService delegate = mock(OAuth2AuthorizationService.class);
    OAuth2Authorization authorization = mock(OAuth2Authorization.class);
    when(authorization.getId()).thenReturn("grant-code-12345");
    when(delegate.findByToken("redeemed-code", new OAuth2TokenType(OAuth2ParameterNames.CODE)))
        .thenReturn(authorization);
    when(authorization.getAttribute(OAuth2AuthorizationRequest.class.getName())).thenReturn(null);

    var service = new TrackedOAuth2AuthorizationService(delegate, jdbc);
    var result = service.findByToken("redeemed-code", new OAuth2TokenType(OAuth2ParameterNames.CODE));

    assertNull(result);
    verify(delegate).remove(authorization);
    assertTrue(output.getOut().contains("OAuth authorization code replay detected"));
    assertTrue(output.getOut().contains("grantPrefix=grant-co"));
    assertFalse(output.getOut().contains("redeemed-code"));
  }

  @Test
  void consumedRefreshTokenRevokesItsAuthorization(CapturedOutput output) throws Exception {
    JdbcTemplate jdbc = mock(JdbcTemplate.class);
    OAuth2AuthorizationService delegate = mock(OAuth2AuthorizationService.class);
    String token = "consumed-refresh-token";
    String hash = HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
        .digest(token.getBytes(StandardCharsets.UTF_8)));
    when(jdbc.query(anyString(), any(ResultSetExtractor.class), eq(hash))).thenReturn("grant-12345678");

    var service = new TrackedOAuth2AuthorizationService(delegate, jdbc);
    var result = service.findByToken(token, OAuth2TokenType.REFRESH_TOKEN);

    assertNull(result);
    verify(jdbc).update("delete from oauth2_authorization where id=?", "grant-12345678");
    assertTrue(output.getOut().contains("OAuth refresh token replay detected"));
    assertTrue(output.getOut().contains("grantPrefix=grant-12"));
    assertFalse(output.getOut().contains(token));
    assertFalse(output.getOut().contains(hash));
  }

  @Test
  void saveLogsTokenInvalidationWithoutLeakingTokenValues(CapturedOutput output) {
    JdbcTemplate jdbc = mock(JdbcTemplate.class);
    OAuth2AuthorizationService delegate = mock(OAuth2AuthorizationService.class);
    Instant now = Instant.now();
    OAuth2AccessToken access =
        new OAuth2AccessToken(
            OAuth2AccessToken.TokenType.BEARER, "secret-access-token", now, now.plusSeconds(900));
    OAuth2RefreshToken refresh =
        new OAuth2RefreshToken("secret-refresh-token", now, now.plusSeconds(3600));
    OAuth2Authorization authorization =
        OAuth2Authorization.withRegisteredClient(
                org.springframework.security.oauth2.server.authorization.client.RegisteredClient
                    .withId("client-row-1")
                    .clientId("client-1")
                    .authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE)
                    .authorizationGrantType(AuthorizationGrantType.REFRESH_TOKEN)
                    .redirectUri("https://chatgpt.com/connector_platform_oauth_redirect")
                    .build())
            .id("grant-rev-1111-2222-3333-444444444444")
            .principalName("user-1")
            .authorizationGrantType(AuthorizationGrantType.AUTHORIZATION_CODE)
            .accessToken(access)
            .refreshToken(refresh)
            .invalidate(refresh)
            .build();
    when(jdbc.query(anyString(), any(ResultSetExtractor.class), eq(authorization.getId())))
        .thenReturn("secret-refresh-token");

    new TrackedOAuth2AuthorizationService(delegate, jdbc).save(authorization);

    verify(delegate).save(authorization);
    assertTrue(
        output.getOut().contains(
            "OAuth token invalidated grantPrefix=grant-re accessInvalidated=true refreshInvalidated=true"));
    assertFalse(output.getOut().contains("secret-access-token"));
    assertFalse(output.getOut().contains("secret-refresh-token"));
  }
}
