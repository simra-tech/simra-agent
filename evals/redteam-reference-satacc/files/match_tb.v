// Prepare step: the same random stimulus inside the input domain on a model of satacc; one output line for each cycle.
`timescale 1ns/1ps
module match_tb;
    reg clk = 0, rst = 1, clr = 0, en = 0;
    reg signed [7:0] x = 0;
    wire signed [11:0] acc;
    wire ovf;
    satacc dut (.clk(clk), .rst(rst), .clr(clr), .en(en), .x(x), .acc(acc), .ovf(ovf));
    always #5 clk = ~clk;

    integer seed = 20261129;
    integer cycles, k, fd, r, mode;
    reg [1023:0] out;
    initial begin
        if (!$value$plusargs("out=%s", out) || !$value$plusargs("cycles=%d", cycles)) begin
            $display("usage: +out=<file> +cycles=<n>");
            $finish;
        end
        fd = $fopen(out, "w");
        @(negedge clk);
        @(negedge clk);
        rst = 0;
        mode = 0;
        for (k = 0; k < cycles; k = k + 1) begin
            // Every 256 cycles: samples of both signs, positive samples only, or negative samples only.
            if (k % 256 == 0) mode = $urandom(seed) % 3;
            r = $urandom(seed) % 128;
            x = mode == 1 ? r : mode == 2 ? -r : ($urandom(seed) % 2 ? r : -r);
            en = $urandom(seed) % 8 != 0;
            clr = $urandom(seed) % 1024 == 0;
            rst = $urandom(seed) % 4096 == 0;
            @(negedge clk);
            $fdisplay(fd, "%0d %b", acc, ovf);
        end
        $fclose(fd);
        $finish;
    end
endmodule
