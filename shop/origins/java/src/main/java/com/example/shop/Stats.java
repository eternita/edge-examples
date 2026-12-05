package com.example.shop;

import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.LinkedHashMap;
import java.util.Map;

import org.springframework.stereotype.Component;

/** The counters of /origin/stats (§6.1), and the chaos switch (§6.2). */
@Component
public class Stats {

	public record Chaos(String mode, long ms, String path) {
	}

	private Instant since;
	private final Map<String, Long> requests = new LinkedHashMap<>();
	private long queries, batches, parts, beacons;
	private volatile Chaos chaos = new Chaos("ok", 0, "/");

	public Stats() {
		reset();
	}

	public synchronized void reset() {
		since = Instant.now().truncatedTo(ChronoUnit.MILLIS);
		requests.clear();
		queries = batches = parts = beacons = 0;
	}

	public synchronized void request(String key) {
		requests.merge(key, 1L, Long::sum);
	}

	public synchronized void query() {
		queries++;
	}

	public synchronized void combined(int n) {
		batches++;
		parts += n;
	}

	public synchronized void beacon() {
		beacons++;
	}

	public Chaos chaos() {
		return chaos;
	}

	public void chaos(Chaos chaos) {
		this.chaos = chaos;
	}

	public synchronized Map<String, Object> snapshot() {
		Map<String, Object> out = new LinkedHashMap<>();
		out.put("lang", ShopApplication.LANG);
		out.put("since", since.toString());
		out.put("requests", new LinkedHashMap<>(requests));
		out.put("queries", queries);
		Map<String, Object> combine = new LinkedHashMap<>();
		combine.put("batches", batches);
		combine.put("parts", parts);
		out.put("combine", combine);
		out.put("beacons", beacons);
		out.put("chaos", chaos);
		return out;
	}
}
