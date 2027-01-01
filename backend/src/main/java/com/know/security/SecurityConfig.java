package com.know.security;

import io.jsonwebtoken.*;
import io.jsonwebtoken.security.Keys;
import jakarta.servlet.*;
import jakarta.servlet.http.*;
import java.io.IOException;
import java.nio.charset.StandardCharsets;
import java.util.*;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.context.annotation.*;
import org.springframework.security.config.Customizer;
import org.springframework.security.config.annotation.web.builders.HttpSecurity;
import org.springframework.security.config.http.SessionCreationPolicy;
import org.springframework.security.core.authority.SimpleGrantedAuthority;
import org.springframework.security.core.userdetails.*;
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder;
import org.springframework.security.crypto.password.PasswordEncoder;
import org.springframework.security.web.*;
import org.springframework.security.web.authentication.UsernamePasswordAuthenticationFilter;
import org.springframework.web.cors.*;
import org.springframework.web.filter.OncePerRequestFilter;

@Configuration
public class SecurityConfig {
  @Bean
  PasswordEncoder passwordEncoder() {
    return new BCryptPasswordEncoder();
  }

  @Bean
  UserDetailsService userDetailsService() {
    return username -> {
      throw new UsernameNotFoundException(username);
    };
  }

  @Bean
  CorsConfigurationSource corsConfigurationSource(@Value("${app.cors-origins}") String origins) {
    CorsConfiguration c = new CorsConfiguration();
    c.setAllowedOrigins(
        Arrays.stream(origins.split(","))
            .map(String::trim)
            .filter(origin -> !origin.isBlank())
            .toList());
    c.setAllowedMethods(List.of("GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"));
    c.setAllowedHeaders(List.of("Authorization", "Content-Type"));
    UrlBasedCorsConfigurationSource s = new UrlBasedCorsConfigurationSource();
    s.registerCorsConfiguration("/**", c);
    return s;
  }

  @Bean
  SecurityFilterChain chain(HttpSecurity http, @Value("${app.jwt-secret}") String secret)
      throws Exception {
    http.csrf(c -> c.disable())
        .cors(Customizer.withDefaults())
        .headers(h -> h.frameOptions(frame -> frame.deny()))
        .exceptionHandling(
            e ->
                e.authenticationEntryPoint(
                    (request, response, exception) ->
                        response.sendError(
                            HttpServletResponse.SC_UNAUTHORIZED, "Authentication required")))
        .sessionManagement(s -> s.sessionCreationPolicy(SessionCreationPolicy.STATELESS))
        // JWT authentication runs on the original request, not the servlet's error
        // redispatch. Preserve that error's status instead of issuing a false 401.
        .authorizeHttpRequests(
            a ->
                a.dispatcherTypeMatchers(DispatcherType.ERROR)
                    .permitAll()
                    .requestMatchers(
                        "/actuator/health",
                        "/api/v1/auth/google/config",
                        "/api/v1/auth/register",
                        "/api/v1/auth/login",
                        "/api/v1/auth/google",
                        "/ws/timers",
                        "/mcp",
                        "/connect/openai/**",
                        "/.well-known/oauth-protected-resource",
                        "/.well-known/oauth-protected-resource/mcp",
                        "/.well-known/openai-apps-challenge",
                        "/v3/api-docs/**",
                        "/swagger-ui/**",
                        "/swagger-ui.html")
                    .permitAll()
                    .anyRequest()
                    .authenticated())
        .addFilterBefore(new JwtFilter(secret), UsernamePasswordAuthenticationFilter.class);
    return http.build();
  }

  static class JwtFilter extends OncePerRequestFilter {
    final javax.crypto.SecretKey key;

    JwtFilter(String s) {
      key = Keys.hmacShaKeyFor(s.getBytes(StandardCharsets.UTF_8));
    }

    protected void doFilterInternal(HttpServletRequest r, HttpServletResponse res, FilterChain f)
        throws ServletException, IOException {
      String h = r.getHeader("Authorization");
      if (h != null && h.startsWith("Bearer "))
        try {
          String id =
              Jwts.parser()
                  .verifyWith(key)
                  .build()
                  .parseSignedClaims(h.substring(7))
                  .getPayload()
                  .getSubject();
          // Controllers read the principal as a user id; a token without one is not a login.
          UUID.fromString(Objects.requireNonNull(id));
          var auth =
              new org.springframework.security.authentication.UsernamePasswordAuthenticationToken(
                  id, null, List.of(new SimpleGrantedAuthority("ROLE_USER")));
          org.springframework.security.core.context.SecurityContextHolder.getContext()
              .setAuthentication(auth);
        } catch (JwtException | IllegalArgumentException | NullPointerException ignored) {
        }
      f.doFilter(r, res);
    }
  }
}
