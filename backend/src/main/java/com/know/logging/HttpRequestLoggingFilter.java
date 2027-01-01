package com.know.logging;

import jakarta.servlet.FilterChain;
import jakarta.servlet.ServletException;
import jakarta.servlet.http.HttpServletRequest;
import jakarta.servlet.http.HttpServletResponse;
import java.io.IOException;
import java.util.Locale;
import org.slf4j.Logger;
import org.slf4j.LoggerFactory;
import org.springframework.boot.autoconfigure.security.SecurityProperties;
import org.springframework.core.annotation.Order;
import org.springframework.http.MediaType;
import org.springframework.stereotype.Component;
import org.springframework.web.filter.OncePerRequestFilter;

/**
 * Logs one concise access-log line for every completed HTTP request. Runs ahead of Spring
 * Security's FilterChainProxy so security-handled OAuth2 and discovery endpoints are also logged.
 */
@Component
@Order(SecurityProperties.DEFAULT_FILTER_ORDER - 10)
public class HttpRequestLoggingFilter extends OncePerRequestFilter {
  private static final Logger log = LoggerFactory.getLogger(HttpRequestLoggingFilter.class);

  @Override
  protected void doFilterInternal(
      HttpServletRequest request, HttpServletResponse response, FilterChain filterChain)
      throws ServletException, IOException {
    long startedAt = System.nanoTime();
    String uri = request.getRequestURI();
    boolean oauthDiagnosticPath = isOAuthDiagnosticPath(uri);
    String oauthGrantType = "-";
    String oauthTokenTypeHint = "-";
    String oauthResourceState = "-";
    if (oauthDiagnosticPath && canSafelyInspectOAuthParameters(request, uri)) {
      if ("/oauth2/token".equals(uri)) {
        oauthGrantType = safeGrantType(request.getParameter("grant_type"));
        oauthResourceState = resourceState(request.getParameter("resource"));
      } else if ("/oauth2/authorize".equals(uri)) {
        oauthResourceState = resourceState(request.getParameter("resource"));
      } else if ("/oauth2/revoke".equals(uri)) {
        oauthTokenTypeHint = safeTokenTypeHint(request.getParameter("token_type_hint"));
      }
    }
    try {
      filterChain.doFilter(request, response);
    } finally {
      long durationMillis = (System.nanoTime() - startedAt) / 1_000_000;
      if ("/mcp".equals(uri)) {
        log.info(
            "MCP request method={} path={} status={} contentType={} accept={} contentLength={} authorization={} userAgent={} responseContentType={} wwwAuthenticate={} ({} ms)",
            request.getMethod(),
            uri,
            response.getStatus(),
            safe(request.getContentType()),
            safe(request.getHeader("Accept")),
            request.getContentLengthLong(),
            authorizationKind(request.getHeader("Authorization")),
            safe(request.getHeader("User-Agent")),
            safe(response.getContentType()),
            safe(response.getHeader("WWW-Authenticate")),
            durationMillis);
      } else if (oauthDiagnosticPath) {
        log.info(
            "OAuth request method={} path={} status={} grantType={} tokenTypeHint={} resource={} authorization={} userAgent={} ({} ms)",
            request.getMethod(),
            uri,
            response.getStatus(),
            oauthGrantType,
            oauthTokenTypeHint,
            oauthResourceState,
            authorizationKind(request.getHeader("Authorization")),
            safe(request.getHeader("User-Agent")),
            durationMillis);
      } else {
        log.info(
            "{} {} {} ({} ms)",
            request.getMethod(),
            uri,
            response.getStatus(),
            durationMillis);
      }
    }
  }

  private static boolean isOAuthDiagnosticPath(String uri) {
    return uri != null && (uri.startsWith("/oauth2/") || uri.startsWith("/.well-known/"));
  }

  private static boolean canSafelyInspectOAuthParameters(HttpServletRequest request, String uri) {
    if (!"/oauth2/token".equals(uri)
        && !"/oauth2/authorize".equals(uri)
        && !"/oauth2/revoke".equals(uri)) {
      return false;
    }
    if ("GET".equalsIgnoreCase(request.getMethod())) return true;
    String contentType = request.getContentType();
    if (contentType == null || contentType.isBlank()) return false;
    try {
      return MediaType.APPLICATION_FORM_URLENCODED.includes(MediaType.parseMediaType(contentType));
    } catch (IllegalArgumentException malformedContentType) {
      return false;
    }
  }

  private static String safeGrantType(String grantType) {
    if (grantType == null || grantType.isBlank()) return "-";
    return switch (grantType) {
      case "authorization_code",
          "refresh_token",
          "client_credentials",
          "urn:ietf:params:oauth:grant-type:device_code" -> grantType;
      default -> "other";
    };
  }

  private static String safeTokenTypeHint(String hint) {
    if (hint == null || hint.isBlank()) return "-";
    return switch (hint) {
      case "access_token", "refresh_token" -> hint;
      default -> "other";
    };
  }

  private static String resourceState(String resource) {
    if (resource == null) return "absent";
    return resource.isBlank() ? "blank" : "present";
  }

  private static String authorizationKind(String authorization) {
    if (authorization == null || authorization.isBlank()) return "missing";
    int separator = authorization.indexOf(' ');
    String scheme = separator < 0 ? authorization : authorization.substring(0, separator);
    return switch (scheme.toLowerCase(Locale.ROOT)) {
      case "bearer" -> "bearer-present";
      case "basic" -> "basic-present";
      default -> "other-present";
    };
  }

  private static String safe(String value) {
    if (value == null || value.isBlank()) return "-";
    String singleLine = value.replaceAll("[\\r\\n\\p{Cntrl}]", "?");
    return singleLine.length() > 256 ? singleLine.substring(0, 256) : singleLine;
  }
}
