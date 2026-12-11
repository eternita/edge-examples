package com.example.shop;

import java.io.IOException;
import java.util.Set;

import org.apache.catalina.connector.Connector;
import org.frontcache.FrontCacheFilter;
import org.frontcache.io.FrontCacheIOServlet;
import org.frontcache.resilience.stream.FcDashboardStreamServlet;
import org.springframework.beans.factory.annotation.Value;
import org.springframework.boot.web.embedded.tomcat.TomcatServletWebServerFactory;
import org.springframework.boot.web.server.WebServerFactoryCustomizer;
import org.springframework.boot.web.servlet.FilterRegistrationBean;
import org.springframework.boot.web.servlet.ServletRegistrationBean;
import org.springframework.context.annotation.Bean;
import org.springframework.context.annotation.Configuration;
import org.springframework.context.annotation.Profile;
import org.springframework.core.Ordered;

import jakarta.servlet.DispatcherType;
import jakarta.servlet.Filter;
import jakarta.servlet.FilterChain;
import jakarta.servlet.FilterConfig;
import jakarta.servlet.ServletException;
import jakarta.servlet.ServletRequest;
import jakarta.servlet.ServletResponse;
import jakarta.servlet.http.HttpServletRequest;

/**
 * Topology #1: Frontcache as a servlet filter inside this app (the `filter` profile).
 *
 * This is all of it. The routes, the headers and the templates are the ones the standalone edge reads
 * in the default profile, and FRONTCACHE_HOME/conf is the same frontcache/conf - so every chapter of
 * the tutorial behaves the same, with no edge container. A cache miss goes down the filter chain to
 * the controller instead of over the network; nothing else changes after the entry point.
 *
 * The app listens twice. :9080 (frontcache.port) is the store with the filter in front, what visitors
 * reach. :8000 is the same app without it: the origin the tutorial reads /origin/stats from, and the
 * one the filter fetches includes from (front-cache.origin-host / origin-http-port), as the standalone
 * edge does.
 */
@Configuration
@Profile("filter")
public class FilterMode {

	/**
	 * Frontcache's own endpoints, answered outside the filter as the standalone server answers them:
	 * the management API (the agent, the console, the tests) and the console's realtime stream, which
	 * must never be buffered by a cache in front of it.
	 */
	private static final Set<String> FRONTCACHE_ENDPOINTS = Set.of("/frontcache-io", "/fc-dashboard.stream", "/hystrix.stream");

	@Bean
	WebServerFactoryCustomizer<TomcatServletWebServerFactory> frontcacheConnector(@Value("${frontcache.port}") int port) {
		return factory -> {
			Connector connector = new Connector(TomcatServletWebServerFactory.DEFAULT_PROTOCOL);
			connector.setPort(port);
			factory.addAdditionalTomcatConnectors(connector);
		};
	}

	@Bean
	FilterRegistrationBean<Filter> frontcacheFilter(@Value("${frontcache.port}") int port) {
		FrontCacheFilter frontcache = new FrontCacheFilter();
		FilterRegistrationBean<Filter> registration = new FilterRegistrationBean<>(new Filter() {
			@Override
			public void init(FilterConfig config) throws ServletException {
				frontcache.init(config);
			}

			@Override
			public void doFilter(ServletRequest req, ServletResponse res, FilterChain chain) throws IOException, ServletException {
				HttpServletRequest http = (HttpServletRequest) req;
				if (port == req.getLocalPort() && !FRONTCACHE_ENDPOINTS.contains(http.getRequestURI()))
					frontcache.doFilter(req, res, chain);
				else
					chain.doFilter(req, res);
			}

			@Override
			public void destroy() {
				frontcache.destroy();
			}
		});
		registration.addUrlPatterns("/*");
		registration.setName("FrontCacheFilter");
		registration.setOrder(Ordered.HIGHEST_PRECEDENCE);
		// A guard rule that holds a request and then serves it - a pace: (chapter 23) or delay:<d> alone -
		// parks it in Servlet async and releases it by an ASYNC dispatch, which must come back through the
		// filter: web.xml's <async-supported>true</async-supported> and <dispatcher>REQUEST</dispatcher>
		// <dispatcher>ASYNC</dispatcher>. Spring Boot maps a filter for REQUEST alone unless told.
		registration.setAsyncSupported(true);
		registration.setDispatcherTypes(DispatcherType.REQUEST, DispatcherType.ASYNC);
		return registration;
	}

	/** The management API: invalidate, reload-*, get-guard-rules, ... - what /admin/price and the console call. */
	@Bean
	ServletRegistrationBean<FrontCacheIOServlet> frontcacheIO() {
		return new ServletRegistrationBean<>(new FrontCacheIOServlet(), "/frontcache-io");
	}

	/** The console's realtime dashboard stream (and its pre-2.7 path). */
	@Bean
	ServletRegistrationBean<FcDashboardStreamServlet> frontcacheStream() {
		ServletRegistrationBean<FcDashboardStreamServlet> registration = new ServletRegistrationBean<>(new FcDashboardStreamServlet(), "/fc-dashboard.stream", "/hystrix.stream");
		registration.setAsyncSupported(true);
		return registration;
	}
}
