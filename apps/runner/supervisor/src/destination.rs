use serde::{Deserialize, Serialize};
use std::io::{self, Read, Write};
use std::os::unix::net::UnixListener;
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::thread;
use std::time::{Duration, Instant};

#[derive(Serialize, Clone)]
pub struct Pending {
    id: u32,
    url: String,
}

#[derive(Serialize, Deserialize, Clone)]
#[serde(deny_unknown_fields)]
pub struct Response {
    id: u32,
    status: u16,
    bytes: Option<Vec<u8>>,
}

#[derive(Default)]
struct State {
    closed: bool,
    pending: Option<Pending>,
    response: Option<Response>,
}

#[derive(Default, Clone)]
pub struct Exchange(Arc<(Mutex<State>, Condvar)>);

impl Exchange {
    pub fn pending(&self) -> Option<Pending> {
        self.0 .0.lock().unwrap().pending.clone()
    }
    pub fn respond(&self, response: &Response) -> bool {
        let mut state = self.0 .0.lock().unwrap();
        if state.closed
            || !state.pending.as_ref().is_some_and(|p| p.id == response.id)
            || response.bytes.as_ref().is_some_and(|b| b.len() > 32768)
        {
            return false;
        }
        state.pending = None;
        state.response = Some(response.clone());
        self.0 .1.notify_all();
        true
    }
    pub fn close(&self) {
        let mut state = self.0 .0.lock().unwrap();
        state.closed = true;
        state.pending = None;
        self.0 .1.notify_all();
    }
    pub fn listen(&self, path: &Path) -> io::Result<Listener> {
        let socket = UnixListener::bind(path)?;
        socket.set_nonblocking(true)?;
        let exchange = self.clone();
        let task = thread::spawn(move || {
            let mut id = 0u32;
            while !exchange.0 .0.lock().unwrap().closed {
                let mut client = match socket.accept() {
                    Ok((client, _)) => client,
                    Err(e) if e.kind() == io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(25));
                        continue;
                    }
                    Err(_) => break,
                };
                if client
                    .set_read_timeout(Some(Duration::from_secs(1)))
                    .is_err()
                    || client
                        .set_write_timeout(Some(Duration::from_secs(1)))
                        .is_err()
                {
                    continue;
                }
                // One line, bounded even for a client that never sends a newline.
                let deadline = Instant::now() + Duration::from_secs(1);
                let mut line = Vec::new();
                let mut chunk = [0; 512];
                while line.len() <= 4096 && Instant::now() < deadline && !line.contains(&b'\n') {
                    match client.read(&mut chunk) {
                        Ok(0) | Err(_) => break,
                        Ok(n) => line.extend_from_slice(&chunk[..n]),
                    }
                }
                let Ok(url) = std::str::from_utf8(&line) else {
                    continue;
                };
                if !url.ends_with('\n') || url.len() > 4096 {
                    continue;
                }
                id += 1;
                let mut state = exchange.0 .0.lock().unwrap();
                if state.closed {
                    break;
                }
                state.pending = Some(Pending {
                    id,
                    url: url.trim_end().to_owned(),
                });
                let (mut state, _) = exchange
                    .0
                     .1
                    .wait_timeout_while(state, Duration::from_secs(45), |s| {
                        !s.closed && s.response.is_none()
                    })
                    .unwrap();
                state.pending = None;
                let response = state.response.take();
                drop(state);
                if let Some(response) = response {
                    let _ = serde_json::to_writer(&mut client, &response);
                    let _ = client.flush();
                }
            }
        });
        Ok(Listener(self.clone(), Some(task)))
    }
}

pub struct Listener(Exchange, Option<thread::JoinHandle<()>>);
impl Drop for Listener {
    fn drop(&mut self) {
        self.0.close();
        if let Some(task) = self.1.take() {
            let _ = task.join();
        }
    }
}

// The native HTTPS regression runs the workload in a network-none container
// and drives this control-plane peer from the runner's Node test process.
#[cfg(test)]
#[test]
#[ignore = "driven by command-destination.test.ts"]
fn destination_test_peer() {
    use std::io::BufRead;
    let path = std::env::var("DESTINATION_TEST_SOCKET").unwrap();
    let exchange = Exchange::default();
    let _listener = exchange.listen(Path::new(&path)).unwrap();
    println!("destination-ready");
    for line in io::stdin().lock().lines() {
        let line = line.unwrap();
        if line == "exit" {
            break;
        }
        let pending = if line == "next" {
            let deadline = Instant::now() + Duration::from_secs(10);
            loop {
                if let Some(pending) = exchange.pending() {
                    break pending;
                }
                assert!(Instant::now() < deadline, "no workload request");
                thread::sleep(Duration::from_millis(10));
            }
        } else {
            let response = serde_json::from_str(&line).unwrap();
            assert!(exchange.respond(&response));
            continue;
        };
        println!(
            "destination-request {}",
            serde_json::to_string(&pending).unwrap()
        );
    }
}
